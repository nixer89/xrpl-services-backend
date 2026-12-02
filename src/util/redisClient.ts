import * as config from './config';

const Redis = require('ioredis');

//creates a redis connection. REDIS_URL (redis:// or rediss://, incl. password) wins over DB_IP + REDIS_PASSWORD.
//Nothing set: DB_IP (default 127.0.0.1), port 6379, no password
export function createRedisClient(options: any): any {
    return config.REDIS_URL ? new Redis(config.REDIS_URL, options)
                            : new Redis(Object.assign({ host: config.DB_IP, port: 6379 }, config.REDIS_PASSWORD ? { password: config.REDIS_PASSWORD } : {}, options));
}
