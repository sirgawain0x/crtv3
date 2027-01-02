// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const zero = '0x' + '0'.repeat(64);
const state = vi.hoisted(() => ({
  text: 'Will it ship?\u241fgeneral\u241fen_US',
  token: 'ETH' as 'ETH' | 'USDC',
  openingTs: 1n,
  timeout: 1n,
  finalized: 2n,
  arbitrating: false,
  bond: 0n,
  answer: ('0x' + '0'.repeat(64)) as string | null,
}));
const mockGetFinalAnswer = vi.hoisted(() => vi.fn(async () => state.answer));
vi.mock('@/lib/sdk/reality-eth/reality-eth-question-wrapper', () => ({
  canQuestionBeFinalized: (q: { finalize_ts?: bigint | number; is_pending_arbitration?: boolean }) =>
    !q.is_pending_arbitration && Number(q.finalize_ts ?? 0) > 0,
  getQuestion: async () => ({
    question: state.text,
    token: state.token,
    template_id: 0n,
    opening_ts: state.openingTs,
    timeout: state.timeout,
    finalize_ts: state.finalized,
    is_pending_arbitration: state.arbitrating,
    bounty: 0n,
    bond: state.bond,
    min_bond: 0n,
    best_answer: '0x' + '0'.repeat(64),
    history_hash: '0x' + '0'.repeat(64),
  }),
  getFinalAnswer: mockGetFinalAnswer,
}));
vi.mock('graphql-request', () => ({ gql: (parts: TemplateStringsArray) => parts.join(''), request: async () => ({ question: { answers: [] } }) }));
vi.mock('./BetForm', () => ({ BetForm: () => <div>MOCK_BET_FORM</div> }));
vi.mock('./ClaimWinningsCard', () => ({ ClaimWinningsCard: () => null }));
vi.mock('./EvidenceSubmissionModal', () => ({ EvidenceSubmissionModal: () => null }));
vi.mock('@/components/Videos/ShareDialog', () => ({ ShareDialog: () => null }));
import { PredictionDetails } from './PredictionDetails';
beforeEach(() => {
  state.text = 'Will it ship?\u241fgeneral\u241fen_US';
  state.token = 'ETH';
  state.openingTs = 1n;
  state.timeout = 1n;
  state.finalized = 2n;
  state.arbitrating = false;
  state.bond = 0n;
  state.answer = zero;
  mockGetFinalAnswer.mockClear();
});
afterEach(() => vi.unstubAllGlobals());
async function withDetails(assertions: (container: HTMLDivElement) => void) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ metadata: null })));
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => { root.render(<PredictionDetails questionId={zero} />); });
    assertions(container);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
}
it('renders a finalized zero-valued boolean answer as resolved No', async () => {
  await withDetails(container => {
    expect(mockGetFinalAnswer).toHaveBeenCalledOnce();
    expect(container.textContent).toContain('Will it ship?');
    expect(container.textContent).toContain('Resolved');
    expect(container.textContent).toContain('Final Answer');
    expect(container.textContent).toContain('No');
    expect(container.textContent).not.toContain('Waiting for resolution');
  });
});
it('does not present the unanswered zero default as a submitted leading answer', async () => {
  state.finalized = 0n; state.answer = null;
  await withDetails(container => {
    expect(mockGetFinalAnswer).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain('· leading');
    expect(container.textContent).not.toContain('Final Answer');
  });
});
it('does not offer an invented default prediction when verified text is unavailable', async () => {
  state.text = '';
  await withDetails(container => {
    expect(container.textContent).toContain('Prediction text is temporarily unavailable');
    expect(container.textContent).not.toContain('Outcomes');
  });
});

it('keeps unanswered USDC market open past opening_ts + timeout', async () => {
  state.token = 'USDC';
  state.openingTs = 1n;
  state.timeout = 86_400n;
  state.finalized = 0n;
  state.answer = null;
  await withDetails(container => {
    expect(container.textContent).toContain('Open for Answers');
    expect(container.textContent).toContain('MOCK_BET_FORM');
    expect(container.textContent).not.toContain('This prediction is closed');
  });
});

it('locks USDC answering before opening_ts with Awaiting Outcome notice', async () => {
  const future = BigInt(Math.floor(Date.now() / 1000) + 3_600);
  state.token = 'USDC';
  state.openingTs = future;
  state.timeout = 86_400n;
  state.finalized = 0n;
  state.answer = null;
  await withDetails(container => {
    expect(container.textContent).toContain('Awaiting Outcome');
    expect(container.textContent).toContain('Answers are not open yet');
    expect(container.textContent).not.toContain('MOCK_BET_FORM');
  });
});

it('allows challenging during Finalizing when a newer answer reset finalize_ts', async () => {
  const future = BigInt(Math.floor(Date.now() / 1000) + 3_600);
  state.token = 'USDC';
  state.openingTs = 1n;
  state.timeout = 86_400n;
  state.finalized = future;
  state.bond = 1_000_000n;
  state.answer = null;
  await withDetails(container => {
    expect(container.textContent).toContain('Finalizing');
    expect(container.textContent).toContain('MOCK_BET_FORM');
  });
});

it('locks answering during Kleros arbitration', async () => {
  state.token = 'USDC';
  state.openingTs = 1n;
  state.timeout = 86_400n;
  state.finalized = 0n;
  state.arbitrating = true;
  state.answer = null;
  await withDetails(container => {
    expect(container.textContent).toContain('Arbitration Pending');
    expect(container.textContent).not.toContain('MOCK_BET_FORM');
  });
});

it('renders a Watch linked video button when a Creative TV video URL is embedded in the title', async () => {
  state.text =
    'Will the video reach 50 views (https://tv.creativeplatform.xyz/discover/202611302216551184caa996390ef0) before January 2, 2027, 04:59 UTC?\u241fgeneral\u241fen_US';
  state.token = 'USDC';
  state.openingTs = 1n;
  state.timeout = 86_400n;
  state.finalized = 0n;
  state.answer = null;
  await withDetails(container => {
    const link = container.querySelector('a[href="/discover/202611302216551184caa996390ef0"]');
    expect(link).not.toBeNull();
    expect(link?.textContent).toContain('Watch linked video');
  });
});
