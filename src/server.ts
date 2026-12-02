import * as Xumm from './xumm';
import * as DB from './db';
import * as apiRoute from './api';
import * as config from './util/config';
import * as scheduler from 'node-schedule';
import pino from 'pino';
import { isOriginAllowed, safeEqual, filterAllowedOrigins, isHeadRequestToApi, ClientInfo } from './util/security';
import { getRequestClient } from './util/clientAddress';
import { alertLog, clean } from './util/logging';
import { createRedisClient } from './util/redisClient';
import { watchCommandErrors } from './util/redisWatch';
import { escrowServiceConfigProblems } from './util/escrowService';

require('log-timestamp');

//a rejected promise which nobody handles is reported and does not stop the server
process.on('unhandledRejection', (reason:any) => {
  alertLog("unhandled promise rejection: " + clean(reason && reason.stack ? reason.stack : reason, 1000));
});

process.on('uncaughtException', (err:any) => {
  //the state of the process is unknown after an uncaught exception: report and stop (the process manager starts the server again)
  alertLog("uncaught exception, server is stopping: " + clean(err && err.stack ? err.stack : err, 1000));
  setTimeout(() => process.exit(1), 1000);
});

const rateLimit = require('@fastify/rate-limit');

//REDIS_URL or DB_IP (+ REDIS_PASSWORD), see util/redisClient
const redis = createRedisClient({
  connectionName: 'xumm-backend',
  connectTimeout: 500,
  maxRetriesPerRequest: 1,
  //this connection is only used for the rate limits of all routes: a command fails right away while redis is not connected, so requests do not wait for it
  enableOfflineQueue: false
})

//rate limits are not applied while the store (redis) does not work (skipOnError). That must not go unnoticed: one ALERT line per minute
// - for connection problems (error event of the connection, or a command which fails while the connection is not ready)
// - for a command of the rate limit store which fails although the connection is up (see watchCommandErrors below)
let lastRedisAlert:number = 0;
let lastRedisCommandAlert:number = 0;

function redisAlert(err: any, commandName?: string) {
  let now:number = Date.now();

  if(commandName && redis.status === 'ready') {
    if(now - lastRedisCommandAlert > 60000) {
      lastRedisCommandAlert = now;
      alertLog("redis is connected but the command '" + clean(commandName, 40) + "' of the rate limit store failed, rate limits are NOT applied: " + clean(err && err.message ? err.message : err, 300));
    }
  } else if(now - lastRedisAlert > 60000) {
    lastRedisAlert = now;
    alertLog("redis is not available, rate limits are NOT applied: " + clean(err));
  }
}

redis.on('error', (err) => redisAlert(err));

//the origins which are accepted for requests from browsers (origin check and CORS), from the AllowedOrigins collection.
//With REQUIRE_HTTPS_ORIGINS only https origins (and HTTP_ORIGIN_EXCEPTIONS) are used. Without it all of them are used and the others are reported
async function loadAllowedOrigins(): Promise<string[]> {
  let origins = filterAllowedOrigins(await mongo.getAllowedOriginsAsArray(), config.REQUIRE_HTTPS_ORIGINS, config.HTTP_ORIGIN_EXCEPTIONS);

  if(origins.ignored.length > 0)
    console.log("origins without https are ignored (REQUIRE_HTTPS_ORIGINS): " + clean(origins.ignored.join(','), 1000));

  if(!config.REQUIRE_HTTPS_ORIGINS) {
    let withoutHttps:string[] = origins.accepted.filter(origin => !origin.startsWith('https://'));

    if(withoutHttps.length > 0)
      console.log("CONFIG WARNING: AllowedOrigins contains origins without https, they are accepted: " + clean(withoutHttps.join(','), 1000) + " (REQUIRE_HTTPS_ORIGINS=true ignores them)");
  }

  return origins.accepted;
}

//requests from the reverse proxy which came without a valid 'x-real-ip' header are all counted as one client. A few of them are normal
//(a request which a program on this host sends directly to the server), many of them mean that the reverse proxy does not set the header
const PROXY_WITHOUT_ADDRESS_PER_MINUTE = 60;
let proxyWithoutAddressCount:number = 0;
let proxyWithoutAddressWindow:number = 0;
let lastProxyWithoutAddressAlert:number = 0;

function countProxyWithoutAddress() {
  let now:number = Date.now();

  if(now - proxyWithoutAddressWindow > 60000) {
    proxyWithoutAddressWindow = now;
    proxyWithoutAddressCount = 0;
  }

  proxyWithoutAddressCount++;

  if(proxyWithoutAddressCount > PROXY_WITHOUT_ADDRESS_PER_MINUTE && now - lastProxyWithoutAddressAlert > 600000) {
    lastProxyWithoutAddressAlert = now;
    alertLog("more than " + PROXY_WITHOUT_ADDRESS_PER_MINUTE + " requests per minute from the reverse proxy have no valid 'x-real-ip' header. They are all counted as ONE client for the rate limits. The reverse proxy has to set 'X-Real-IP' to the address which connected to it");
  }
}

//the address of the client: the key of the rate limits (see util/clientAddress.ts and getClientInfo in util/security.ts)
function getClientIp(req: any): string {
  let client:ClientInfo = getRequestClient(req);

  if(client.proxyWithoutAddress)
    countProxyWithoutAddress();

  return client.address;
}

let mongo = new DB.DB();
let xummBackend:Xumm.Xumm = new Xumm.Xumm();
let allowedOrigins:string[];

//a request was rejected by a rate limit: ALERT line with origin, route and client address.
//At most one line per client and route per minute, so a client which keeps running into a limit does not flood the log
const lastRateLimitAlerts:Map<string, number> = new Map();

function logRateLimitAlert(req: any, clientAddress: any) {
  try {
    let route:string = (req.method || '') + ' ' + (req.routeOptions && req.routeOptions.url ? req.routeOptions.url : 'unknown route');
    let alertKey:string = clean(clientAddress, 100) + '|' + route;
    let now:number = Date.now();

    if(lastRateLimitAlerts.size > 10000) {
      lastRateLimitAlerts.forEach((time, key) => {
        if(now - time > 60000)
          lastRateLimitAlerts.delete(key);
      });

      //still too many different clients: start again
      if(lastRateLimitAlerts.size > 10000)
        lastRateLimitAlerts.clear();
    }

    if(!lastRateLimitAlerts.has(alertKey) || now - lastRateLimitAlerts.get(alertKey) > 60000) {
      lastRateLimitAlerts.set(alertKey, now);
      alertLog("rate limit hit. origin: " + clean(req.headers ? req.headers.origin : null, 200) + " route: " + clean(route, 200) + " client: " + clean(clientAddress, 100));
    }
  } catch(err) {
    //logging must never break the response
  }
}

// Run the server!
const start = async () => {

    //check the configuration before anything is started
    let configErrors:string[] = config.validateConfig();

    if(configErrors.length > 0) {
      for(let i = 0; i < configErrors.length; i++)
        console.log("CONFIG ERROR: " + configErrors[i]);

      process.exit(1);
    }

    let warnings:string[] = config.configWarnings();
    for(let i = 0; i < warnings.length; i++)
      console.log("CONFIG WARNING: " + warnings[i]);

    //logger.file opens the log file asynchronously and without creating the directory. A missing directory crashed the
    //process (ENOENT) and any early process.exit() threw "sonic boom is not ready yet", hiding the real error.
    //sync: true opens the file immediately (no 'ready' wait, no exit flush), mkdir: true creates the directory if missing.
    const fastify = require('fastify')({
      logger: {
        level: 'warn',
        //file: '/home/ubuntu/fastify-logs/xahau/fastify.log' // Will use pino.destination()
      }
    });
    
    console.log("adding response compression");
    await fastify.register(require('@fastify/compress'));
    
    console.log("adding some security headers");
    await fastify.register(require('@fastify/helmet'));

    //every route is limited: RATE_LIMIT_GLOBAL_MAX is shared by all routes without an own limit, the more expensive routes have an own (lower) limit (see api.ts).
    //The counters are stored in redis under a name space of this application (the redis server is shared with other applications which have the same route names).
    await fastify.register(rateLimit, {
      global: true,
      max: config.RATE_LIMIT_GLOBAL_MAX,
      timeWindow: '1 minute',
      redis: redis,
      nameSpace: config.RATE_LIMIT_NAMESPACE,
      skipOnError: true,
      //IPv6 clients are counted per /64 network
      keyGenerator: (req) => rateLimit.normalizeIP(getClientIp(req))
    });

    //the store of the rate limiter runs these commands on the redis connection. A command which fails is reported (see redisAlert)
    if(!watchCommandErrors(redis, ['rateLimit', 'rateLimitRead', 'rateLimitDecr'], redisAlert).includes('rateLimit'))
      console.log("CONFIG WARNING: the commands of the rate limit store can not be watched. A store which fails is only reported for connection problems");

    await fastify.setErrorHandler(function (error, req, reply) {
      //the status code of an error is set on the reply after this handler has run, so the error has to be checked too
      if (reply.statusCode === 429 || (error && error.statusCode === 429)) {

        let ip = getClientIp(req);

        console.log("RATE LIMIT HIT BY: " + clean(ip, 100));
        logRateLimitAlert(req, ip);
        
        error.message = 'You are generating too many transactions in a short period of time. Please calm down and try again later :-)'
      }
      reply.send(error)
    });

    //requests to unknown routes are counted too (with the limit which all routes without an own limit share). The answer is the standard 404 answer
    fastify.setNotFoundHandler({ preHandler: fastify.rateLimit() }, function (request, reply) {
      reply.code(404).send({ message: 'Route ' + request.method + ':' + request.url + ' not found', error: 'Not Found', statusCode: 404 });
    });
      
    if(!config.BITHOMP_API_TOKEN) {
      console.log("No BITHOMP_API_TOKEN set");
    }

    console.log("starting server");
    try {
      //init routes
      
      await mongo.initDb("server");
      await mongo.ensureIndexes()

      console.log("adding cors");
      allowedOrigins = await loadAllowedOrigins();

      console.log("setting allowed origins: " + allowedOrigins);

      //escrow auto release service: every configured origin has to belong to an application, and the configuration of that application
      //(fixAmount, destinationAccount) has to fit to the price of the service. Otherwise its fee payments are not accepted
      let escrowServiceApplications:string[] = [];

      for(let i = 0; i < config.ESCROW_SERVICE_ORIGINS.length; i++) {
        let escrowServiceApplication:string = await mongo.getAppIdForOrigin(config.ESCROW_SERVICE_ORIGINS[i]);

        if(!escrowServiceApplication) {
          console.log("CONFIG WARNING: ESCROW_SERVICE_ORIGINS: no application found in AllowedOrigins for origin " + config.ESCROW_SERVICE_ORIGINS[i]);
        } else if(!escrowServiceApplications.includes(escrowServiceApplication)) {
          escrowServiceApplications.push(escrowServiceApplication);

          let problems:string[] = escrowServiceConfigProblems(await mongo.getOriginProperties(escrowServiceApplication), config.ESCROW_SERVICE_PRICE_DROPS);

          for(let j = 0; j < problems.length; j++)
            console.log("CONFIG WARNING: ESCROW_SERVICE_ORIGINS: application " + clean(escrowServiceApplication, 60) + " (origin " + config.ESCROW_SERVICE_ORIGINS[i] + "): " + problems[j] + ". Its payments are NOT accepted for the escrow auto release service");
        }
      }
      await fastify.register(require('@fastify/cors'), {
        origin: (origin, cb) => {

          //console.log("checking request with origin: " + origin);
          if(!origin) {
            //  Requests will pass
            cb(null, true);
            return;
          }

          //exact match, or fully anchored pattern match (see util/security.ts)
          if(isOriginAllowed(origin, allowedOrigins)) {
            // Requests will pass
            cb(null, true);
            return;
          }

          //reject with 403 instead of a generic 500: fastify logs errors with a 4xx statusCode at info level (no stack trace at level 'warn').
          //origin is JSON encoded so a crafted header can not inject fake log lines
          console.log("CORS: origin not allowed: " + JSON.stringify(origin));
          const originError:any = new Error("Origin not allowed");
          originError.statusCode = 403;
          cb(originError, false);
        },
        methods: 'GET, POST, DELETE, OPTIONS',
        allowedHeaders: ['Content-Type', 'Authorization', 'Accept', 'Origin', 'Referer']
      });
      
      await fastify.addHook('onRequest', (request, reply, done) => {
        request['start'] = Date.now();

        //path without query string
        const requestPath:string = request.raw.url.split('?')[0];

        //HEAD is not offered by the API (GET, POST, DELETE and OPTIONS are). '/' is not affected
        if(isHeadRequestToApi(request.method, request.routeOptions ? request.routeOptions.url : null, requestPath)) {
          reply.code(405).header('allow', 'GET, POST, DELETE, OPTIONS').send();
          return;
        }

        if(request.raw.url != '/' &&
            !request.raw.url.startsWith('/docs/') &&
            !request.raw.url.startsWith('/docs') &&
            //the reset routes are called by the operator (no browser, no origin). They are protected by the token in the header 'x-reset-token'
            requestPath !== '/api/resetCache' &&
            requestPath !== '/api/resetOrigins' &&
            !request.raw.url.startsWith('/api/v1/webhook/') &&
            !(request.raw.url === '/api/v1/webhook') &&
            !request.raw.url.startsWith('/api/v1/sevdesk/getKnownTransactions') &&
            !request.raw.url.startsWith('/api/v1/sevdesk/hasTransaction'))
        {
          if(!request.headers.origin)
            reply.code(400).send('Please provide an origin header. Calls without origin are not allowed');
          else if(!isOriginAllowed(request.headers.origin, allowedOrigins))
            //origin must be on the allow-list (AllowedOrigins collection). Note: non-browser clients can still set any Origin header
            reply.code(403).send('Origin not allowed');
          else
            done()
        } else {
          done()
        }
      });

      await fastify.addHook('onSend', async (request, reply, payload) => {
        // Some code
        if(request['start']) {
          let responseTime = Date.now() - request['start'];
          if(responseTime > 2000) {
            //slow requests go to the normal log, one line each. Only non sensitive data (no body, headers, params, query, url or response payload -> they contain tokens)
            console.log("SLOW REQUEST: " + responseTime + " ms. " + request.method + " " + clean(request.routeOptions?.url, 120) + " status: " + reply.statusCode); //request.routerPath was removed in fastify v5
          }
        }
        
        return payload;
      })

      //reloads the allowed origins of this process. The token (RESET_CACHE_TOKEN) is sent in the header 'x-reset-token' of a POST (not in the url)
      await fastify.post('/api/resetOrigins', { config: { rateLimit: { max: config.RATE_LIMIT_RESET_MAX, timeWindow: '1 minute' } } }, async (request, reply) => {
        try {
            if(safeEqual(config.RESET_CACHE_TOKEN, request.headers['x-reset-token'])) {
                mongo.resetCache();
                xummBackend.resetDBCache();
                allowedOrigins = await loadAllowedOrigins();

                return {success: true }
            } else
                return reply.code(403).send({success: false });
        } catch(err) {
            console.log(JSON.stringify(err));
            return { success : false, error: true, message: 'Something went wrong. Please check your request'};
        }
      });
      
      await xummBackend.init();

      if(await xummBackend.pingXummBackend()) {

        console.log("declaring 200er reponse")
        fastify.get('/', async (request, reply) => {
          reply.code(200).send('I am alive!'); 
        });

        console.log("declaring routes");
        await fastify.register(apiRoute.registerRoutes);
        console.log("finished declaring routes");

        try {
          await fastify.listen({ port: Number(config.SERVER_PORT), host: config.SERVER_HOST });

          console.log("http://localhost:"+config.SERVER_PORT);

          fastify.ready(err => {
            if (err) throw err
        });
        } catch(err) {
          console.log('Error starting server:', err)
        }

        //escrow auto release: paid escrows which are not registered yet are tried again by this worker
        apiRoute.startEscrowPaymentSweep();

        scheduler.scheduleJob("tmpInfoTableCleanup", {minute: 5}, () => cleanupTmpInfoTable());
        //trustline tracking is disabled on Xahau (see handleWebhookRequest), so there is nothing to clean up
        //scheduler.scheduleJob("trustlineTableCleanup", {minute: 1}, () => cleanupTrustlineTable());

      } else {
          console.log("Xumm backend not available");
          process.exit(1);
      }
    } catch (err) {
      fastify.log.error(err);
      process.exit(1);
    }
}

async function cleanupTmpInfoTable() {
  //console.log("cleaning up cleanupTmpInfoTable")
  //get all temp info documents
  let tmpInfoEntries:any[] = await mongo.getAllTempInfoForCleanup();
  console.log("cleanup having entries: " + tmpInfoEntries.length);
  for(let i = 0; i < tmpInfoEntries.length; i++) {
  
    let filter = {
      applicationId: tmpInfoEntries[i].applicationId,
      payloadId: tmpInfoEntries[i].payloadId,
    }
    //console.log("checking entry: " + JSON.stringify(tmpInfoEntries[i]));
    await mongo.deleteTempInfo(filter);
  }
}

async function cleanupTrustlineTable() {
  //console.log("cleaning up cleanupTmpInfoTable")
  //get all temp info documents
  await mongo.cleanupTrustlineCollection();
}

console.log("running server");
start().catch(err => {
  console.log("Error starting server:");
  console.log(err);
  process.exit(1);
});