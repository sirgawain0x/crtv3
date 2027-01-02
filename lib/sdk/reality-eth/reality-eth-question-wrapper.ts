import { zeroHash, type Hex, type Address, type PublicClient, type WalletClient, erc20Abi, encodeFunctionData, parseAbi, keccak256, encodePacked } from "viem";
import { base } from "@account-kit/infra";
import { getRealityEthContract, getCanonicalRealityEthArbitratorAddress, getRealityEthABI } from "./reality-eth-client";
import { queryRealityEthSubgraph } from "@/lib/subgraph/query-reality-eth-subgraph";
import type { QuestionData } from "./reality-eth-utils";
import { serverLogger } from '@/lib/utils/logger';
import { appendBuilderCode } from "@/lib/utils/builder-code";
import { RPC_LOG_MAX_BLOCKS, recentLogRange } from "@/lib/chain/log-range";
import { BASE_USDC, REALITY_ETH, REALITY_USDC, marketAddress, type MarketToken } from "./market-token";

export interface CreateQuestionParams {
  templateId: number;
  questionText: string;
  arbitrator: Address;
  timeout: number; // seconds
  openingTs: number; // unix timestamp
  nonce: bigint;
  bounty?: bigint; // USDC base units
  minBond?: bigint; // USDC base units (uses askQuestionWithMinBondERC20 when > 0)
}

export interface SubmitAnswerParams {
  questionId: string; // bytes32 as hex string
  answer: string; // bytes32 as hex string
  maxPrevious: bigint;
  bond: bigint; // USDC base units
}

// Reality uses an existing withdrawable balance before calling USDC.transferFrom.
// Approve only the shortfall and batch the approval with the action on Account Kit.
async function sendUsdc(publicClient: PublicClient, wallet: any, data: Hex, amount: bigint): Promise<Hex> {
  const account = wallet.account?.address as Address;
  if (!account) throw new Error("Wallet account not found");
  if (wallet.chain?.id !== undefined && wallet.chain.id !== base.id) throw new Error("Switch to Base.");
  const action = { target: REALITY_USDC, data: appendBuilderCode(data), value: 0n };
  const calls: { target: Address; data: Hex; value: bigint }[] = [];
  if (amount > 0n) {
    const credit = await getBalanceOf(publicClient, account, "USDC");
    const needed = amount - credit;
    if (needed > 0n) {
      const allowance = await publicClient.readContract({
        address: BASE_USDC, abi: erc20Abi, functionName: "allowance", args: [account, REALITY_USDC],
      });
      if (allowance < needed) {
        calls.push({ target: BASE_USDC, value: 0n, data: encodeFunctionData({
          abi: erc20Abi, functionName: "approve", args: [REALITY_USDC, needed],
        }) });
      }
    }
  }
  if (wallet.sendUserOperation) {
    if (!wallet.waitForUserOperationTransaction) throw new Error("Cannot confirm smart account transaction");
    const op = await wallet.sendUserOperation({ uo: calls.length ? [...calls, action] : action });
    const receipt = await wallet.waitForUserOperationTransaction({ hash: op.hash });
    const hash = typeof receipt === "string" ? receipt : receipt?.transactionHash ?? receipt?.receipt?.transactionHash;
    if (!hash) throw new Error("Missing transaction hash");
    return hash;
  }
  for (const approval of calls) {
    const hash = await wallet.sendTransaction({ account, chain: base, to: approval.target, data: approval.data, value: 0n });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error("USDC approval failed");
  }
  return wallet.sendTransaction({ account, chain: base, to: action.target, data: action.data, value: 0n });
}

export async function createQuestion(publicClient: PublicClient, wallet: any, params: CreateQuestionParams) {
  const { templateId, questionText, arbitrator, timeout, openingTs, nonce, bounty = 0n, minBond = 0n } = params;
  if (!questionText.trim() || !timeout) throw new Error("Question and timeout are required");
  if (arbitrator !== getCanonicalRealityEthArbitratorAddress()) throw new Error("Incorrect USDC arbitrator");
  const oracle = await publicClient.readContract({
    address: arbitrator, abi: parseAbi(["function realitio() view returns (address)"]), functionName: "realitio",
  });
  if (oracle.toLowerCase() !== REALITY_USDC.toLowerCase()) throw new Error("Kleros proxy does not point to USDC Reality.eth");
  const fee = await getRealityEthContract(publicClient).read.arbitrator_question_fees([arbitrator]) as bigint;
  if (bounty < fee) throw new Error("Question funding must cover the Kleros question fee.");
  const data = minBond > 0n
    ? encodeFunctionData({
        abi: getRealityEthABI(),
        functionName: "askQuestionWithMinBondERC20",
        args: [BigInt(templateId), questionText, arbitrator, timeout, openingTs, nonce, minBond, bounty],
      })
    : encodeFunctionData({
        abi: getRealityEthABI(),
        functionName: "askQuestionERC20",
        args: [BigInt(templateId), questionText, arbitrator, timeout, openingTs, nonce, bounty],
      });
  return sendUsdc(publicClient, wallet, data, bounty);
}

export async function submitAnswer(publicClient: PublicClient, wallet: any, params: SubmitAnswerParams) {
  const { questionId, answer, maxPrevious, bond } = params;
  if (bond <= 0n) throw new Error("Bond must be positive.");
  const data = encodeFunctionData({
    abi: getRealityEthABI(), functionName: "submitAnswerERC20",
    args: [questionId, answer, maxPrevious, bond],
  });
  return sendUsdc(publicClient, wallet, data, bond);
}

export async function readMarket(publicClient: PublicClient, questionId: string) {
  const read = (address: Address) => getRealityEthContract(publicClient, address).read.questions([questionId as Hex]);
  const current = await read(REALITY_USDC);
  if (Number((current as any)[3]) > 0) return { token: "USDC" as const, data: current };
  const legacy = await read(REALITY_ETH);
  if (!Number((legacy as any)[3])) throw new Error("Unknown Reality.eth question");
  return { token: "ETH" as const, data: legacy };
}

export interface RealityEthQuestion {
  token: MarketToken;
  arbitrator: Address;
  question: string;
  template_id?: bigint | number;
  opening_ts: bigint;
  timeout: bigint;
  finalize_ts: bigint;
  is_pending_arbitration: boolean;
  bounty: bigint;
  best_answer: string; // bytes32 hex string
  history_hash: string; // bytes32 hex string
  bond: bigint;
  min_bond: bigint;
  [key: string]: any; // Allow additional properties
}

/**
 * Get question details from Reality.eth contract
 * 
 * @param publicClient - Viem public client
 * @param questionId - Question ID (bytes32 as hex string)
 * @returns Question data
 */
export async function getQuestion(
  publicClient: PublicClient,
  questionId: string
): Promise<RealityEthQuestion> {
  try {
    const { token, data: questionDataRaw } = await readMarket(publicClient, questionId);
    const contractAddress = marketAddress(token);

    // Map the raw data (which might be an array/tuple) to our interface
    // struct Question {
    //     bytes32 content_hash;
    //     address arbitrator;
    //     uint32 opening_ts;
    //     uint32 timeout;
    //     uint32 finalize_ts;
    //     bool is_pending_arbitration;
    //     uint256 bounty;
    //     bytes32 best_answer;
    //     bytes32 history_hash;
    //     uint256 bond;
    //     uint256 min_bond;
    // }
    let structData: any = {};

    if (Array.isArray(questionDataRaw)) {
      structData = {
        content_hash: questionDataRaw[0],
        arbitrator: questionDataRaw[1],
        opening_ts: questionDataRaw[2],
        timeout: questionDataRaw[3],
        finalize_ts: questionDataRaw[4],
        is_pending_arbitration: questionDataRaw[5],
        bounty: questionDataRaw[6],
        best_answer: questionDataRaw[7],
        history_hash: questionDataRaw[8],
        bond: questionDataRaw[9],
        min_bond: questionDataRaw[10],
      };
    } else {
      structData = questionDataRaw;
    }

    // Recover immutable text from the index before making any log RPC request.
    // Verify it against on-chain content_hash; indexed state never replaces chain state.
    let questionText = "";
    const acceptText = (candidate: unknown, templateId: unknown): boolean => {
      if (typeof candidate !== "string" || !candidate.trim() || templateId == null) return false;
      try {
        const template = BigInt(String(templateId));
        const contentHash = keccak256(encodePacked(
          ['uint256', 'uint32', 'string'],
          [template, Number(structData.opening_ts), candidate],
        ));
        if (contentHash.toLowerCase() !== String(structData.content_hash).toLowerCase()) return false;
        questionText = candidate;
        structData.template_id = template;
        return true;
      } catch {
        return false;
      }
    };
    try {
      const indexed = await queryRealityEthSubgraph<{
        question?: { id: string; question: string; template_id: string };
      }>(`query QuestionText($id: ID!) {
        question(id: $id) { id question template_id }
      }`, { id: questionId.toLowerCase() });
      if (indexed?.question?.id?.toLowerCase() === questionId.toLowerCase()) {
        acceptText(indexed.question.question, indexed.question.template_id);
      }
    } catch {
      serverLogger.warn("Prediction text index unavailable; trying only recent creation logs.");
    }

    // A newly created question may not be indexed yet. Bound the fallback to ten
    // blocks; never scan chain history on page loads or metadata requests.
    if (!questionText) {
      try {
        const latest = await publicClient.getBlockNumber();
        const logs = await publicClient.getLogs({
          address: contractAddress,
          event: parseAbi(['event LogNewQuestion(bytes32 indexed question_id, address indexed user, uint256 template_id, string question, bytes32 indexed content_hash, address arbitrator, uint32 timeout, uint32 opening_ts, uint256 nonce, uint256 created)'])[0],
          args: { question_id: questionId as `0x${string}` },
          fromBlock: latest > 9n ? latest - 9n : 0n,
          toBlock: latest,
        });
        for (const log of logs) {
          const args = log.args as { question?: string; template_id?: bigint | number };
          if (acceptText(args.question, args.template_id)) break;
        }
      } catch {
        serverLogger.warn("Prediction text unavailable in bounded recent logs.");
      }
    }

    return {
      ...structData,
      token,
      question: questionText,
      // Ensure bigints are returned as is, conversions happen in UI
    } as RealityEthQuestion;

  } catch (error) {
    serverLogger.error("Error fetching question:", error);
    throw new Error("Failed to fetch question from contract");
  }
}

export function canQuestionBeFinalized(
  question: Pick<RealityEthQuestion, "finalize_ts" | "is_pending_arbitration">
): boolean {
  return !question.is_pending_arbitration && Number(question.finalize_ts ?? 0) > 0;
}

/**
 * Get the final answer for a question
 * 
 * @param publicClient - Viem public client
 * @param questionId - Question ID (bytes32 as hex string)
 * @returns Final answer (bytes32 as hex string)
 */
export async function getFinalAnswer(
  publicClient: PublicClient,
  questionId: string,
  token: MarketToken
): Promise<string | null> {
  const contract = getRealityEthContract(publicClient, marketAddress(token));

  try {
    const finalized = await isQuestionFinalized(publicClient, questionId, token);
    if (!finalized) {
      return null;
    }

    const answer = await contract.read.resultFor([questionId as `0x${string}`]);
    return answer as unknown as string;
  } catch (error: any) {
    // Check if the error is due to the question not being finalized
    if (error?.message?.includes("question must be finalized") ||
      error?.cause?.message?.includes("question must be finalized")) {
      return null;
    }

    serverLogger.error("Error fetching final answer:", error);
    throw new Error("Failed to fetch final answer");
  }
}

/**
 * Answer history entry from LogNewAnswer events (chronological order)
 */
export interface AnswerHistoryEntry {
  answer: `0x${string}`;
  history_hash: `0x${string}`;
  user: Address;
  bond: bigint;
  ts: bigint;
  is_commitment: boolean;
}

// LogNewAnswer contains the hash AFTER each answer. Claims consume the
// preceding hashes, newest answer first, starting at the remaining chain tip.
function orderedHistory(entries: AnswerHistoryEntry[], tip: Hex) {
  const pending = [...entries];
  const ordered: AnswerHistoryEntry[] = [];
  let previous: Hex = zeroHash;
  while (pending.length) {
    const index = pending.findIndex(entry =>
      keccak256(encodePacked(
        ["bytes32", "bytes32", "uint256", "address", "bool"],
        [previous, entry.answer, entry.bond, entry.user, entry.is_commitment]
      )) === entry.history_hash
    );
    if (index < 0) break;
    const [entry] = pending.splice(index, 1);
    ordered.push(entry);
    previous = entry.history_hash;
    if (previous === tip) return ordered;
  }
  throw new Error("Incomplete answer history. Wait for indexing before claiming.");
}

// Viem transports may retry requests. Stop waiting at the fallback deadline
// and never issue additional chunks after it; an in-flight transport may finish
// independently, but its late result will not be used.
async function readBeforeDeadline<T>(read: () => Promise<T>, deadline: number): Promise<T> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("Answer history RPC time budget exceeded");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Answer history RPC time budget exceeded")), remaining);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function getAnswerHistory(
  publicClient: PublicClient,
  questionId: string
): Promise<AnswerHistoryEntry[]> {
  const { token, data } = await readMarket(publicClient, questionId);
  const tip = (data as Hex[])[8];
  if (tip === zeroHash) return [];
  let indexed: AnswerHistoryEntry[] = [];
  try {
    const result = await queryRealityEthSubgraph<{
      answers: Array<{ answer: Hex; history_hash: Hex; answerer: Address; bond: string; created: string; is_commitment: boolean }>;
    }>(`query GetHistory($qId: String!) {
      answers(first: 1000, where: {question: $qId}, orderBy: created, orderDirection: asc) {
        answer history_hash answerer bond created is_commitment
      }
    }`, { qId: questionId.toLowerCase() });
    indexed = (result?.answers ?? []).map(a => ({
      answer: a.answer, history_hash: a.history_hash, user: a.answerer,
      bond: BigInt(a.bond), ts: BigInt(a.created), is_commitment: a.is_commitment,
    }));
    return orderedHistory(indexed, tip);
  } catch {
    // The index may be briefly behind. Reuse its entries but never trust
    // them without reconstructing the complete chain to the on-chain tip.
  }

  // Only repair recent gaps; do not scan from the contract deployment in a
  // browser/status request. At most 3 bounded chunks (24k blocks total).
  // A historical gap that cannot be proved complete is unavailable, not empty.
  const entries = [...indexed];
  const deadline = Date.now() + 8_000;
  try {
    let toBlock = await readBeforeDeadline(() => publicClient.getBlockNumber(), deadline);
    const event = parseAbi(["event LogNewAnswer(bytes32 answer, bytes32 indexed question_id, bytes32 history_hash, address indexed user, uint256 bond, uint256 ts, bool is_commitment)"])[0];
    for (let chunk = 0; chunk < 3 && Date.now() < deadline; chunk++) {
      const range = recentLogRange(toBlock, RPC_LOG_MAX_BLOCKS);
      const logs = await readBeforeDeadline(() => publicClient.getLogs({
        address: marketAddress(token),
        event,
        args: { question_id: questionId as Hex },
        ...range,
        strict: true,
      }), deadline);
      entries.push(...logs.map(log => log.args));
      try {
        return orderedHistory(entries, tip);
      } catch {
        if (range.fromBlock === 0n) break;
        toBlock = range.fromBlock - 1n;
      }
    }
  } catch {
    // RPC failures cannot establish an empty or partial answer history.
  }
  throw new Error("Incomplete answer history. Wait for indexing before claiming.");
}

export function buildClaimWinningsParams(entries: AnswerHistoryEntry[]) {
  const newestFirst = [...entries].reverse();
  return {
    history_hashes: newestFirst.map((_, i) => newestFirst[i + 1]?.history_hash ?? zeroHash),
    addrs: newestFirst.map(entry => entry.user),
    bonds: newestFirst.map(entry => entry.bond),
    answers: newestFirst.map(entry => entry.answer),
  };
}

/**
 * Claim winnings for a finalized question. Distributes bounty and bonds to winners' contract balances.
 * Anyone can call this. Winners must then call withdraw() to receive the market token.
 */
export async function claimWinnings(
  publicClient: PublicClient,
  walletClient: WalletClient | any,
  params: {
    questionId: string;
    history_hashes: `0x${string}`[];
    addrs: Address[];
    bonds: bigint[];
    answers: `0x${string}`[];
  }
): Promise<`0x${string}`> {
  const contractAddress = marketAddress((await readMarket(publicClient, params.questionId)).token);
  const account = walletClient.account?.address;
  if (!account) throw new Error("Wallet account not found");

  const abi = getRealityEthABI();
  const data = encodeFunctionData({
    abi,
    functionName: "claimWinnings",
    args: [
      params.questionId as `0x${string}`,
      params.history_hashes,
      params.addrs,
      params.bonds,
      params.answers,
    ],
  });

  if (walletClient.sendUserOperation && typeof walletClient.sendUserOperation === "function") {
    const op = await walletClient.sendUserOperation({
      uo: { target: contractAddress, data: appendBuilderCode(data as `0x${string}`), value: 0n },
    });
    if (walletClient.waitForUserOperationTransaction) {
      const receipt = await walletClient.waitForUserOperationTransaction({ hash: op.hash });
      if (typeof receipt === "string") return receipt as `0x${string}`;
      if (receipt && typeof receipt === "object") {
        if ("transactionHash" in receipt) return (receipt as any).transactionHash as `0x${string}`;
        if ("receipt" in receipt && (receipt as any).receipt?.transactionHash)
          return (receipt as any).receipt.transactionHash as `0x${string}`;
      }
    }
    return op.hash as `0x${string}`;
  }

  const hash = await walletClient.sendTransaction({
    chain: walletClient.chain || base,
    to: contractAddress,
    data,
    value: 0n,
    account,
  });
  return hash;
}

/**
 * Withdraw your balance from the Reality.eth contract to your wallet.
 * Call after claimWinnings (or when you have balance from other questions).
 */
export async function withdraw(
  publicClient: PublicClient,
  walletClient: WalletClient | any,
  token: MarketToken
): Promise<`0x${string}`> {
  const contractAddress = marketAddress(token);
  const account = walletClient.account?.address;
  if (!account) throw new Error("Wallet account not found");

  const abi = getRealityEthABI();
  const data = encodeFunctionData({ abi, functionName: "withdraw", args: [] });

  if (walletClient.sendUserOperation && typeof walletClient.sendUserOperation === "function") {
    const op = await walletClient.sendUserOperation({
      uo: { target: contractAddress, data: appendBuilderCode(data as `0x${string}`), value: 0n },
    });
    if (walletClient.waitForUserOperationTransaction) {
      const receipt = await walletClient.waitForUserOperationTransaction({ hash: op.hash });
      if (typeof receipt === "string") return receipt as `0x${string}`;
      if (receipt && typeof receipt === "object") {
        if ("transactionHash" in receipt) return (receipt as any).transactionHash as `0x${string}`;
        if ("receipt" in receipt && (receipt as any).receipt?.transactionHash)
          return (receipt as any).receipt.transactionHash as `0x${string}`;
      }
    }
    return op.hash as `0x${string}`;
  }

  return walletClient.sendTransaction({
    chain: walletClient.chain || base,
    to: contractAddress,
    data,
    value: 0n,
    account,
  });
}

/**
 * Get a user's balance held in the Reality.eth contract (claimable via withdraw).
 */
export async function getBalanceOf(
  publicClient: PublicClient,
  address: Address,
  token: MarketToken
): Promise<bigint> {
  const contract = getRealityEthContract(publicClient, marketAddress(token));
  const r = await contract.read.balanceOf([address]);
  return typeof r === "bigint" ? r : (r as unknown as bigint[])[0];
}

/**
 * Check if a question is finalized.
 */
export async function isQuestionFinalized(
  publicClient: PublicClient,
  questionId: string,
  token: MarketToken
): Promise<boolean> {
  const contract = getRealityEthContract(publicClient, marketAddress(token));
  const r = await contract.read.isFinalized([questionId as `0x${string}`]);
  return typeof r === "boolean" ? r : (r as unknown as boolean[])[0];
}

/**
 * Create question with encoded text
 * 
 * Helper function that combines question encoding with creation
 */
export async function createQuestionWithData(
  publicClient: PublicClient,
  walletClient: WalletClient,
  questionData: QuestionData,
  params: Omit<CreateQuestionParams, "questionText">
): Promise<`0x${string}`> {
  const { encodeQuestionText, validateQuestionData } = await import("./reality-eth-utils");
  // Validate question data
  const validation = validateQuestionData(questionData);
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  // Encode question text
  let questionText: string;
  try {
    questionText = encodeQuestionText(questionData);

    if (!questionText || typeof questionText !== 'string' || questionText.trim().length === 0) {
      throw new Error("Failed to encode question text: result is empty or invalid");
    }

    serverLogger.debug("✅ Question text encoded successfully, length:", questionText.length);
  } catch (encodeError: any) {
    serverLogger.error("❌ Error encoding question text:", encodeError);
    serverLogger.error("❌ Question data:", questionData);
    throw new Error(`Failed to encode question text: ${encodeError?.message || 'Unknown error'}`);
  }

  // Create question
  return createQuestion(publicClient, walletClient, {
    ...params,
    questionText,
  });
}
