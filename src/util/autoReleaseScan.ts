import { convertHexToString } from "xrpl";

//reading of the fee payments of the escrow auto release service from 'account_tx' entries (API v1 layout). Used by scripts/scanAutoReleasePayments.ts.
//No network access in here

export type ParsedPayment = {
  txid?: string;
  ledgerIndex?: number;
  dateIso?: string;
  payer?: string;
  owner: string;
  sequence: number;
  memo: string;
};

export function rippleTimeToDateIso(rippleTime?: number): string | undefined {
  if (typeof rippleTime !== "number") return undefined;
  // Ripple epoch starts 2000-01-01T00:00:00Z
  const unixSeconds = rippleTime + 946684800;
  return new Date(unixSeconds * 1000).toISOString();
}

export function getMemoStrings(tx: any): string[] {
  const memos = tx?.Memos;
  if (!Array.isArray(memos)) return [];

  const out: string[] = [];
  for (const m of memos) {
    const memo = m?.Memo;
    if (!memo) continue;

    const parts: string[] = [];
    for (const k of ["MemoType", "MemoFormat", "MemoData"] as const) {
      if (typeof memo[k] === "string" && memo[k].length > 0) {
        try {
          parts.push(convertHexToString(memo[k]));
        } catch {
          // ignore invalid hex
        }
      }
    }

    if (parts.length > 0) out.push(parts.join(" "));
  }

  return out;
}

export function parseOwnerAndSequence(memo: string): { owner: string; sequence: number } | null {
  // Example:
  // "Payment for Auto Release of Escrow via xApp! Owner:r... Sequence: 98469506"
  const ownerMatch = memo.match(/Owner\s*:\s*(r[1-9A-HJ-NP-Za-km-z]{24,34})/i);
  const seqMatch = memo.match(/Sequence\s*:\s*(\d+)/i);
  if (!ownerMatch || !seqMatch) return null;

  const owner = ownerMatch[1];
  const sequence = parseInt(seqMatch[1], 10);
  if (!owner || !Number.isSafeInteger(sequence)) return null;

  return { owner, sequence };
}

//a fee payment: a successful Payment in a validated ledger which delivered exactly the fee (XRP, in drops) to the destination account.
//The delivered amount from the metadata counts, not the Amount field of the transaction.
export function isValidatedFeePayment(entry: any, destination: string, feeDrops: string): boolean {
  const tx = entry?.tx;
  const meta = entry?.meta;

  if (!tx || typeof tx !== "object" || tx.TransactionType !== "Payment") return false;
  if (entry.validated !== true) return false;
  if (!meta || typeof meta !== "object" || meta.TransactionResult !== "tesSUCCESS") return false;
  if (typeof destination !== "string" || destination.length === 0 || tx.Destination !== destination) return false;
  if (typeof feeDrops !== "string" || !/^[1-9][0-9]*$/.test(feeDrops)) return false;
  // Only XRP: the delivered amount is a string in drops
  if (typeof meta.delivered_amount !== "string") return false;

  return meta.delivered_amount === feeDrops;
}

//returns the fee payment with its escrow reference, or null if the entry is not a fee payment for an escrow of the payer.
// - the payer is the account which sent the payment (tx.Account)
// - the escrow reference from the memo is only accepted if the escrow owner is the payer
// - one transaction counts once, whatever number of memos it has
export function parseFeePayment(entry: any, destination: string, feeDrops: string): ParsedPayment | null {
  if (!isValidatedFeePayment(entry, destination, feeDrops)) return null;

  const tx = entry.tx;
  if (typeof tx.Account !== "string" || tx.Account.length === 0) return null;

  for (const memo of getMemoStrings(tx)) {
    if (!memo.toLowerCase().includes("payment for auto release of escrow")) continue;

    const parsedInfo = parseOwnerAndSequence(memo);
    if (!parsedInfo) continue;

    if (parsedInfo.owner !== tx.Account) continue;

    return {
      txid: tx.hash,
      ledgerIndex: tx.ledger_index,
      dateIso: rippleTimeToDateIso(tx.date),
      payer: tx.Account,
      owner: parsedInfo.owner,
      sequence: parsedInfo.sequence,
      memo,
    };
  }

  return null;
}
