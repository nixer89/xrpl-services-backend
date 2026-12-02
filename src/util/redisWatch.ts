//reports failed commands of a redis client. The error of a command only reaches the caller of the command, and the rate limiter goes on
//without a counter when its store fails (skipOnError). Without this, a store which answers with errors would not be noticed.

//Wraps the given commands of the client (commands which were added with defineCommand are functions of the client object itself).
//onError is called with the error and the name of the command whenever one of them fails. The caller of the command gets the same result as before.
//Returns the names of the commands which are watched now
export function watchCommandErrors(client: any, commandNames: string[], onError: (err: any, commandName: string) => void): string[] {
    let watched:string[] = [];

    if(!client || !Array.isArray(commandNames) || typeof onError !== 'function')
        return watched;

    for(let i = 0; i < commandNames.length; i++) {
        const name:string = commandNames[i];
        const original:any = client[name];

        if(typeof original !== 'function')
            continue;

        const report = (err: any) => {
            try {
                onError(err, name);
            } catch(reportError) {
                //reporting must never break the command
            }
        };

        client[name] = function(...args: any[]) {
            const last:number = args.length - 1;

            if(last >= 0 && typeof args[last] === 'function') {
                const callback:any = args[last];

                args[last] = function(err: any, ...results: any[]) {
                    if(err)
                        report(err);

                    return callback.call(this, err, ...results);
                };

                return original.apply(this, args);
            }

            const result:any = original.apply(this, args);

            if(result && typeof result.then === 'function')
                result.then(undefined, report);

            return result;
        };

        watched.push(name);
    }

    return watched;
}
