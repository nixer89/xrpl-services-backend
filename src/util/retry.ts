//runs a check up to 'attempts' times and waits 'waitMs' between two attempts. Returns true as soon as one attempt returned true,
//false if none did. An attempt which throws counts as not successful
export async function tryRepeatedly(attempts: number, waitMs: number, check: (attempt: number) => Promise<boolean>, sleep?: (ms: number) => Promise<void>): Promise<boolean> {
    const wait = typeof sleep === 'function' ? sleep : ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));

    for(let attempt = 1; attempt <= attempts; attempt++) {
        try {
            if((await check(attempt)) === true)
                return true;
        } catch(err) {
            //next attempt
        }

        if(attempt < attempts)
            await wait(waitMs);
    }

    return false;
}
