import { beforeEach, describe, expect, it, vi } from 'vitest';
import { encodePacked, keccak256, type Address, type Hex, type PublicClient } from 'viem';
const mocks = vi.hoisted(() => ({ question: vi.fn(), indexed: vi.fn(), isFinalized: vi.fn(), resultFor: vi.fn() }));
vi.mock('./reality-eth-client', () => ({
  getRealityEthContract: () => ({
    read: {
      questions: mocks.question,
      isFinalized: mocks.isFinalized,
      resultFor: mocks.resultFor,
    },
  }),
  getRealityEthContractAddress: () => '0x0000000000000000000000000000000000000001',
  getRealityEthABI: () => [],
}));
vi.mock('./reality-eth-utils', () => { throw new Error('Write-only DOM formatter must not load during question reads'); });
vi.mock('@/lib/subgraph/query-reality-eth-subgraph', () => ({ queryRealityEthSubgraph: mocks.indexed }));
vi.mock('@/lib/utils/logger', () => ({ serverLogger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
import { canQuestionBeFinalized, getAnswerHistory, getFinalAnswer, getQuestion, type AnswerHistoryEntry } from './reality-eth-question-wrapper';
const id = '0x' + 'a'.repeat(64);
const zero = '0x' + '0'.repeat(64);
const text = 'Will it ship?\u241fgeneral\u241fen_US';
const hash = keccak256(encodePacked(['uint256', 'uint32', 'string'], [0n, 100, text]));
const getLogs = vi.fn();
const getBlockNumber = vi.fn();
const client = { getLogs, getBlockNumber } as unknown as PublicClient;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.question.mockResolvedValue([hash, '0x' + '0'.repeat(40), 100n, 1000n, 200n, false, 42n, zero, zero, 0n, 0n]);
  mocks.indexed.mockResolvedValue({ question: { id, question: text, template_id: '0' } });
  getBlockNumber.mockResolvedValue(100n);
  getLogs.mockResolvedValue([]);
});
describe('prediction text recovery without historical scans', () => {
  it('uses hash-verified indexed text and preserves authoritative chain state', async () => {
    const result = await getQuestion(client, id);
    expect(result).toMatchObject({ question: text, template_id: 0n, bounty: 42n, best_answer: zero });
    expect(getLogs).not.toHaveBeenCalled();
    expect(getBlockNumber).not.toHaveBeenCalled();
  });
  it('rejects tampered indexed text and bounds new-question fallback to ten blocks', async () => {
    mocks.indexed.mockResolvedValue({ question: { id, question: 'Tampered', template_id: '0' } });
    getLogs.mockResolvedValue([{ args: { question: text, template_id: 0n } }]);
    expect((await getQuestion(client, id)).question).toBe(text);
    expect(getLogs).toHaveBeenCalledOnce();
    expect(getLogs).toHaveBeenCalledWith(expect.objectContaining({ fromBlock: 91n, toBlock: 100n }));
  });
  it('does not use metadata for another question', async () => {
    mocks.indexed.mockResolvedValue({ question: { id: '0xwrong', question: text, template_id: '0' } });
    expect((await getQuestion(client, id)).question).toBe('');
  });
  it('retains chain state when index and recent logs fail, without a synthetic error title', async () => {
    mocks.indexed.mockRejectedValue(new Error('Unavailable'));
    getLogs.mockRejectedValue(new Error('RPC range rejected'));
    expect(await getQuestion(client, id)).toMatchObject({ question: '', bounty: 42n });
    expect(getLogs).toHaveBeenCalledTimes(1);
  });
  it('also validates fallback event text against the on-chain content hash', async () => {
    mocks.indexed.mockResolvedValue(null);
    getLogs.mockResolvedValue([{ args: { question: 'Tampered', template_id: 0n } }]);
    expect((await getQuestion(client, id)).question).toBe('');
  });
});

describe('answer history recovery without unbounded scans', () => {
  const answerer = ('0x' + '1'.repeat(40)) as Address;
  const firstAnswer = ('0x' + '2'.repeat(64)) as Hex;
  const nextAnswer = ('0x' + '3'.repeat(64)) as Hex;

  const entry = (previous: Hex, answer: Hex, bond: bigint): AnswerHistoryEntry => ({
    answer, user: answerer, bond, ts: 42n, is_commitment: false,
    history_hash: keccak256(encodePacked(
      ['bytes32', 'bytes32', 'uint256', 'address', 'bool'],
      [previous, answer, bond, answerer, false],
    )),
  });
  const first = entry(zero as Hex, firstAnswer, 1n);
  const second = entry(first.history_hash, nextAnswer, 2n);
  const row = (e: AnswerHistoryEntry) => ({
    answer: e.answer, answerer: e.user, bond: String(e.bond), created: String(e.ts),
    is_commitment: e.is_commitment, history_hash: e.history_hash,
  });
  const setTip = (tip: Hex) => {
    mocks.question.mockResolvedValue([hash, answerer, 100n, 1000n, 200n, false, 42n, zero, tip, 0n, 0n]);
    getBlockNumber.mockResolvedValue(78_000_000n);
  };

  it('returns verified complete indexed history without any log scan', async () => {
    setTip(second.history_hash);
    mocks.indexed.mockResolvedValue({ answers: [row(second), row(first)] });
    expect(await getAnswerHistory(client, id)).toEqual([first, second]);
    expect(getBlockNumber).not.toHaveBeenCalled();
    expect(getLogs).not.toHaveBeenCalled();
  });

  it('repairs an indexed prefix with bounded recent logs and verifies the entire tip', async () => {
    setTip(second.history_hash);
    mocks.indexed.mockResolvedValue({ answers: [row(first)] });
    getLogs.mockResolvedValue([{ args: second }]);
    expect(await getAnswerHistory(client, id)).toEqual([first, second]);
    expect(getLogs).toHaveBeenCalledTimes(1);
    expect(getLogs).toHaveBeenCalledWith(expect.objectContaining({
      fromBlock: 77_992_001n, toBlock: 78_000_000n, args: { question_id: id },
    }));
  });

  it('does not return partial history or scan unlimited blocks when the index is down', async () => {
    setTip(second.history_hash);
    mocks.indexed.mockRejectedValue(new Error('Index down'));
    getLogs.mockResolvedValue([{ args: second }]);
    await expect(getAnswerHistory(client, id)).rejects.toThrow('Incomplete answer history');
    expect(getLogs).toHaveBeenCalledTimes(3);
    expect(getLogs.mock.calls.map(([range]) => [range.fromBlock, range.toBlock])).toEqual([
      [77_992_001n, 78_000_000n],
      [77_984_001n, 77_992_000n],
      [77_976_001n, 77_984_000n],
    ]);
  });

  it('can reconstruct history spanning recent chunks, newest chunk fetched first', async () => {
    setTip(second.history_hash);
    mocks.indexed.mockResolvedValue({ answers: [] });
    getLogs.mockResolvedValueOnce([{ args: second }]).mockResolvedValueOnce([{ args: first }]);
    expect(await getAnswerHistory(client, id)).toEqual([first, second]);
    expect(getLogs).toHaveBeenCalledTimes(2);
  });

  it('stops after RPC failure and never treats it as zero answers', async () => {
    setTip(second.history_hash);
    mocks.indexed.mockRejectedValue(new Error('Index down'));
    getLogs.mockRejectedValue(new Error('RPC unavailable'));
    await expect(getAnswerHistory(client, id)).rejects.toThrow('Incomplete answer history');
    expect(getLogs).toHaveBeenCalledTimes(1);
  });

  it('stops waiting at the RPC deadline and does not start another chunk', async () => {
    vi.useFakeTimers();
    try {
      setTip(second.history_hash);
      mocks.indexed.mockRejectedValue(new Error('Index down'));
      getLogs.mockImplementation(() => new Promise(() => {}));
      const pending = getAnswerHistory(client, id);
      const expected = expect(pending).rejects.toThrow('Incomplete answer history');
      await vi.advanceTimersByTimeAsync(8_000);
      await expected;
      expect(getLogs).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('clamps a short chain to genesis and stops after one chunk', async () => {
    setTip(second.history_hash);
    getBlockNumber.mockResolvedValue(10n);
    mocks.indexed.mockResolvedValue(null);
    getLogs.mockResolvedValue([]);
    await expect(getAnswerHistory(client, id)).rejects.toThrow('Incomplete answer history');
    expect(getLogs).toHaveBeenCalledTimes(1);
    expect(getLogs).toHaveBeenCalledWith(expect.objectContaining({ fromBlock: 0n, toBlock: 10n }));
  });

  it('returns true zero history from the chain without querying the index', async () => {
    setTip(zero as Hex);
    expect(await getAnswerHistory(client, id)).toEqual([]);
    expect(mocks.indexed).not.toHaveBeenCalled();
    expect(getLogs).not.toHaveBeenCalled();
  });
});

describe('final answer guards', () => {
  it('checks whether question state allows finalization', () => {
    expect(canQuestionBeFinalized({ finalize_ts: 0n, is_pending_arbitration: false })).toBe(false);
    expect(canQuestionBeFinalized({ finalize_ts: 0 as unknown as bigint, is_pending_arbitration: false })).toBe(false);
    expect(canQuestionBeFinalized({ finalize_ts: 123n, is_pending_arbitration: true })).toBe(false);
    expect(canQuestionBeFinalized({ finalize_ts: 123n, is_pending_arbitration: false })).toBe(true);
    expect(canQuestionBeFinalized({ finalize_ts: 123 as unknown as bigint, is_pending_arbitration: false })).toBe(true);
  });

  it('returns null without calling resultFor when isFinalized is false', async () => {
    mocks.isFinalized.mockResolvedValue(false);
    expect(await getFinalAnswer(client, id, 'USDC')).toBeNull();
    expect(mocks.isFinalized).toHaveBeenCalledWith([id]);
    expect(mocks.resultFor).not.toHaveBeenCalled();
  });

  it('calls resultFor and returns the bytes32 answer including zero hash when finalized', async () => {
    mocks.isFinalized.mockResolvedValue(true);
    mocks.resultFor.mockResolvedValue(zero);
    expect(await getFinalAnswer(client, id, 'USDC')).toBe(zero);
    expect(mocks.isFinalized).toHaveBeenCalledWith([id]);
    expect(mocks.resultFor).toHaveBeenCalledWith([id]);
  });
});
