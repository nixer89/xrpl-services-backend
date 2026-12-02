import * as net from 'net';

//the address ranges of the Cloudflare proxies, as published at https://www.cloudflare.com/ips-v4 and https://www.cloudflare.com/ips-v6 (taken on 2026-12-02).
//They are the default of the setting CLOUDFLARE_IP_RANGES (see config.ts). When Cloudflare changes its ranges, set CLOUDFLARE_IP_RANGES or update this list
export const CLOUDFLARE_IP_RANGES_DEFAULT:string[] = [
    '173.245.48.0/20',
    '103.21.244.0/22',
    '103.22.200.0/22',
    '103.31.4.0/22',
    '141.101.64.0/18',
    '108.162.192.0/18',
    '190.93.240.0/20',
    '188.114.96.0/20',
    '197.234.240.0/22',
    '198.41.128.0/17',
    '162.158.0.0/15',
    '104.16.0.0/13',
    '104.24.0.0/14',
    '172.64.0.0/13',
    '131.0.72.0/22',
    '2400:cb00::/32',
    '2606:4700::/32',
    '2803:f800::/32',
    '2405:b500::/32',
    '2405:8100::/32',
    '2a06:98c0::/29',
    '2c0f:f248::/32'
];

export interface IpRange {
    address: string,
    prefix: number,
    family: 'ipv4' | 'ipv6'
}

//an address range in CIDR notation ('203.0.113.0/24', '2001:db8::/32') or a single address. Returns null if the value is neither
export function parseIpRange(value: any): IpRange {
    if(typeof value !== 'string')
        return null;

    const parts:string[] = value.trim().split('/');

    if(parts.length > 2 || !/^[0-9a-fA-F:.]+$/.test(parts[0]))
        return null;

    const version:number = net.isIP(parts[0]);

    if(version === 0)
        return null;

    const maxPrefix:number = version === 4 ? 32 : 128;
    let prefix:number = maxPrefix;

    if(parts.length == 2) {
        if(!/^[0-9]{1,3}$/.test(parts[1]))
            return null;

        prefix = parseInt(parts[1], 10);

        if(prefix > maxPrefix)
            return null;
    }

    return {address: parts[0], prefix: prefix, family: version === 4 ? 'ipv4' : 'ipv6'};
}

//returns a function which tells if an address is inside one of the given ranges. Entries which are not a range are left out (config.validateConfig reports them)
export function createIpRangeMatcher(ranges: string[]): (address: string) => boolean {
    const list = new net.BlockList();

    if(Array.isArray(ranges)) {
        for(let i = 0; i < ranges.length; i++) {
            const range:IpRange = parseIpRange(ranges[i]);

            if(range)
                list.addSubnet(range.address, range.prefix, range.family);
        }
    }

    return (address: string) => {
        if(typeof address !== 'string' || !/^[0-9a-fA-F:.]+$/.test(address))
            return false;

        const version:number = net.isIP(address);

        try {
            return version === 4 ? list.check(address, 'ipv4') : (version === 6 ? list.check(address, 'ipv6') : false);
        } catch(err) {
            return false;
        }
    };
}
