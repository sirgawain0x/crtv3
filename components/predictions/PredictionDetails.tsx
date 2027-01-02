"use client";

import { useState, useEffect, useMemo } from "react";
import Link from "next/link";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { base } from "@account-kit/infra";
import { usdcArbitrator, REALITY_ETH_KLEROS_ORACLE_BASE, REALITY_ETH_KLEROS_PRECOG_BASE } from "@/lib/sdk/reality-eth/reality-eth-client";
import { formatMarketAmount, type MarketToken } from "@/lib/sdk/reality-eth/market-token";
import { createPublicClient, http, fallback } from "viem";
import { request } from "graphql-request";
import {
  canQuestionBeFinalized,
  getQuestion,
  getFinalAnswer,
  type RealityEthQuestion,
} from "@/lib/sdk/reality-eth/reality-eth-question-wrapper";
import { GET_QUESTION } from "@/lib/sdk/reality-eth/reality-eth-subgraph";
import {
  answerBytesToLabel,
  formatCategoryLabel,
  type ParsedPredictionDisplay,
} from "@/lib/predictions/parse-prediction-display";
import { enrichPredictionDisplay } from "@/lib/predictions/enrich-prediction-display";
import {
  computeStakeStats,
  type StakeStats,
} from "@/lib/predictions/stake-stats";
import { getRealityMarketLifecycle } from "@/lib/predictions/resolution-state";
import {
  extractReferenceUrlFromText,
  formatUtcDeadline,
  getReferenceLinkPresentation,
} from "@/lib/predictions/question-formatting";
import { BetForm } from "./BetForm";
import { ClaimWinningsCard } from "./ClaimWinningsCard";
import { Clock, ExternalLink, Film, Share2 } from "lucide-react";
import { logger } from "@/lib/utils/logger";
import { EvidenceSubmissionModal } from "./EvidenceSubmissionModal";
import { ShareDialog } from "@/components/Videos/ShareDialog";
import { Collapsible } from "@/components/ui/collapsible";
import { shortenAddress } from "@/lib/utils/utils";
import { getAlchemyApiKey } from "@/lib/web3/alchemy-key";

interface PredictionDetailsProps {
  questionId: string;
}

type QuestionType = ParsedPredictionDisplay["type"];

type PredictionMetadata = {
  title?: string | null;
  questionType?: string | null;
  category?: string | null;
  outcomes?: string[] | null;
};

type AnswerTimelineEntry = {
  answer: string;
  bond: string;
  answerer: string;
  created: string;
  label: string | null;
};

interface QuestionData extends Omit<
  RealityEthQuestion,
  "opening_ts" | "timeout" | "finalize_ts"
> {
  opening_ts: number;
  timeout: number;
  finalize_ts?: number;
  parsed: ParsedPredictionDisplay;
}

export function PredictionDetails({ questionId }: PredictionDetailsProps) {
  const [question, setQuestion] = useState<QuestionData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [finalAnswer, setFinalAnswer] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [answerTimeline, setAnswerTimeline] = useState<AnswerTimelineEntry[]>(
    []
  );
  const [stakeStats, setStakeStats] = useState<StakeStats | null>(null);

  const publicClient = useMemo(
    () =>
      createPublicClient({
        chain: base,
        transport: fallback([
          http(
            getAlchemyApiKey()
              ? `https://base-mainnet.g.alchemy.com/v2/${getAlchemyApiKey()}`
              : undefined
          ),
          http("https://mainnet.base.org"),
        ]),
      }),
    []
  );

  useEffect(() => {
    async function fetchQuestion() {
      try {
        setIsLoading(true);

        let questionDataRaw;
        try {
          questionDataRaw = await getQuestion(publicClient, questionId);
        } catch (questionError: unknown) {
          const msg =
            questionError instanceof Error ? questionError.message : "";
          logger.error("Error fetching question from contract:", questionError);
          if (
            msg.includes("is_native") ||
            msg.includes("Cannot set properties")
          ) {
            throw new Error(
              "Reality.eth configuration error. The question may not exist or the contract configuration is invalid."
            );
          }
          throw questionError;
        }

        let metadata: PredictionMetadata | null = null;

        try {
          const metaRes = await fetch(
            `/api/predictions/metadata?questionId=${encodeURIComponent(questionId)}`
          );
          if (metaRes.ok) {
            const metaJson = (await metaRes.json()) as {
              metadata?: PredictionMetadata | null;
            };
            metadata = metaJson.metadata ?? null;
          }
        } catch (metaErr) {
          logger.debug("Prediction metadata fetch skipped:", metaErr);
        }

        if (!questionDataRaw.question?.trim() && !metadata?.title?.trim()) {
          throw new Error('Prediction text is temporarily unavailable. Please retry.');
        }

        let subgraphOutcomes: unknown;
        let subgraphCategory: string | null = null;
        let timeline: AnswerTimelineEntry[] = [];
        let parsedDisplay: ParsedPredictionDisplay | null = null;
        let subgraphAnswers: Array<{
          answer: string;
          bond: string;
          answerer: string;
          created: string;
        }> = [];

        if (typeof window !== "undefined") {
          try {
            const endpoint = `${window.location.origin}/api/reality-eth-subgraph`;
            const subgraphData = (await request(endpoint, GET_QUESTION, {
              id: questionId,
            })) as {
              question?: {
                outcomes?: string;
                category?: string;
                answers?: Array<{
                  answer: string;
                  bond: string;
                  answerer: string;
                  created: string;
                }>;
              };
            };

            subgraphOutcomes = subgraphData?.question?.outcomes;
            subgraphCategory = subgraphData?.question?.category ?? null;
            subgraphAnswers = subgraphData?.question?.answers ?? [];

            const { parsed: previewParsed } = await enrichPredictionDisplay(
              questionDataRaw.question ?? "",
              questionDataRaw.template_id,
              { subgraphOutcomes, subgraphCategory, metadata }
            );
            parsedDisplay = previewParsed;

            timeline = subgraphAnswers
              .slice()
              .reverse()
              .slice(0, 8)
              .map((a) => ({
                answer: a.answer,
                bond: a.bond,
                answerer: a.answerer,
                created: a.created,
                label: answerBytesToLabel(a.answer, previewParsed),
              }));
          } catch (subErr) {
            logger.debug("Subgraph enrichment skipped:", subErr);
          }
        }

        const parsed =
          parsedDisplay ??
          (
            await enrichPredictionDisplay(
              questionDataRaw.question ?? "",
              questionDataRaw.template_id,
              { subgraphOutcomes, subgraphCategory, metadata }
            )
          ).parsed;

        const questionData: QuestionData = {
          ...questionDataRaw,
          opening_ts: Number(questionDataRaw.opening_ts),
          timeout: Number(questionDataRaw.timeout),
          finalize_ts: questionDataRaw.finalize_ts
            ? Number(questionDataRaw.finalize_ts)
            : undefined,
          parsed,
        };

        const computedStake = computeStakeStats({
          bounty: questionDataRaw.bounty ?? 0n,
          minBond: questionDataRaw.min_bond ?? 0n,
          leadingBond: questionDataRaw.bond ?? 0n,
          answers: subgraphAnswers,
          parsed,
        });

        setQuestion(questionData);
        setAnswerTimeline(timeline);
        setStakeStats(computedStake);

        if (canQuestionBeFinalized(questionDataRaw)) {
          try {
            const answer = await getFinalAnswer(publicClient, questionId, questionDataRaw.token);
            // Zero is the valid finalized boolean answer "No".
            setFinalAnswer(answer);
          } catch {
            setFinalAnswer(null);
            logger.debug("Question not yet resolved or error fetching answer");
          }
        } else {
          setFinalAnswer(null);
        }
      } catch (err: unknown) {
        logger.error("Error fetching question:", err);
        setError(
          err instanceof Error ? err.message : "Failed to load prediction"
        );
      } finally {
        setIsLoading(false);
      }
    }

    if (questionId) {
      fetchQuestion();
    }
  }, [questionId, publicClient]);

  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-3/4" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-4 text-red-500">
        <div className="font-semibold">Failed to load prediction</div>
        <div className="text-sm mt-1">{error}</div>
      </div>
    );
  }

  if (!question) {
    return (
      <div className="p-4">
        <div>Prediction not found</div>
      </div>
    );
  }

  const { parsed } = question;
  const token: MarketToken = question.token ?? "ETH";
  const formatAmount = (amount: bigint) => formatMarketAmount(amount, token);
  const now = Math.floor(Date.now() / 1000);
  const lifecycle = getRealityMarketLifecycle({
    openingTs: question.opening_ts,
    finalizeTs: question.finalize_ts ?? 0,
    isPendingArbitration: question.is_pending_arbitration,
    isResolved: finalAnswer !== null,
    now,
  });
  const isScheduled = lifecycle.isScheduled;
  const isFinalizing = lifecycle.isFinalizing;
  const isPendingArbitration = lifecycle.isPendingArbitration;
  const isResolved = finalAnswer !== null || lifecycle.isFinalized;
  const canSubmitAnswer = lifecycle.canSubmitAnswer;
  const knownProxy = (token === "USDC" ? [usdcArbitrator()] : [REALITY_ETH_KLEROS_ORACLE_BASE, REALITY_ETH_KLEROS_PRECOG_BASE])
    .some(proxy => proxy && proxy.toLowerCase() === question.arbitrator?.toLowerCase());

  const finalLabel = finalAnswer
    ? answerBytesToLabel(finalAnswer, parsed)
    : null;
  const hasSubmittedAnswer = question.bond > 0n || (question.finalize_ts ?? 0) > 0 ||
    (Boolean(question.history_hash) && !/^0x0{64}$/i.test(question.history_hash));
  const leadingLabel = hasSubmittedAnswer && question.best_answer
    ? answerBytesToLabel(question.best_answer, parsed)
    : null;
  const referenceLink = getReferenceLinkPresentation(
    extractReferenceUrlFromText(parsed.title)
  );

  return (
    <div className="space-y-6 min-w-0 overflow-x-hidden">
      <div className="min-w-0">
        <h1 className="text-xl sm:text-2xl font-bold mb-3 break-words [overflow-wrap:anywhere]">{parsed.title}</h1>
        <div className="flex gap-2 items-center flex-wrap mb-4">
          <Badge variant="outline">{formatCategoryLabel(parsed.category)}</Badge>
          <Badge variant="secondary">{parsed.language}</Badge>
          {isResolved ? (
            <Badge variant="secondary">Resolved</Badge>
          ) : isPendingArbitration ? (
            <Badge variant="destructive">Arbitration Pending</Badge>
          ) : isFinalizing ? (
            <Badge className="bg-yellow-500 hover:bg-yellow-600">Finalizing</Badge>
          ) : isScheduled ? (
            <Badge variant="outline">Awaiting Outcome</Badge>
          ) : (
            <Badge className="bg-green-600 hover:bg-green-700">Open for Answers</Badge>
          )}
          {!isResolved && knownProxy && (
            <EvidenceSubmissionModal questionId={questionId} arbitrator={question.arbitrator} />
          )}
          <Button
            variant="outline"
            size="icon"
            onClick={() => setShareOpen(true)}
            title="Share Prediction"
          >
            <Share2 className="h-4 w-4" />
          </Button>
          {referenceLink && (
            <Button variant="outline" size="sm" asChild>
              {referenceLink.internalHref ? (
                <Link href={referenceLink.internalHref}>
                  <Film className="mr-1.5 h-3.5 w-3.5" />
                  {referenceLink.label}
                </Link>
              ) : (
                <a
                  href={referenceLink.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {referenceLink.label}
                  <ExternalLink className="ml-1.5 h-3.5 w-3.5" />
                </a>
              )}
            </Button>
          )}
        </div>

        <div className="text-sm text-muted-foreground space-y-1 mb-4">
          <div className="flex items-center gap-1">
            <Clock className="h-3 w-3" />
            <span>
              {isScheduled ? "Opens for answers: " : "Opened for answers: "}
              {formatUtcDeadline(Number(question.opening_ts))}
            </span>
          </div>
          {question.timeout > 0 && (
            <div>
              Challenge period: {Math.round(Number(question.timeout) / 3600)} hours (restarts per
              answer)
            </div>
          )}
          {isFinalizing && question.finalize_ts && (
            <div className="font-semibold text-yellow-600 dark:text-yellow-400">
              Finalizes: {formatUtcDeadline(Number(question.finalize_ts))}
            </div>
          )}
          {question.bounty && Number(question.bounty) > 0 && (
            <div>Bounty: {formatAmount(question.bounty)} {token}</div>
          )}
          {!isResolved && question.bond && Number(question.bond) > 0 && (
            <div>
              Current bond backing:{" "}
              {formatAmount(question.bond)} {token}
            </div>
          )}
        </div>
      </div>

      {parsed.description && (
        <div className="text-foreground/90 break-words [overflow-wrap:anywhere]">{parsed.description}</div>
      )}

      {stakeStats && stakeStats.totalPrizePool > 0n && (
        <Card className="p-4 bg-violet-50 dark:bg-violet-950/30 border-violet-200 dark:border-violet-800">
          <h3 className="text-sm font-medium text-violet-700 dark:text-violet-300 mb-1">
            {isResolved ? "Settled pool" : "At stake"}
          </h3>
          <div className="text-2xl font-bold text-violet-900 dark:text-violet-100">
            {formatAmount(stakeStats.totalPrizePool)} {token}
          </div>
          <div className="mt-2 text-xs text-violet-700/80 dark:text-violet-300/80 space-y-0.5">
            {stakeStats.bounty > 0n && (
              <div>Bounty: {formatAmount(stakeStats.bounty)} {token}</div>
            )}
            {!isResolved && stakeStats.totalBonded > 0n && (
              <div>Total bonded: {formatAmount(stakeStats.totalBonded)} {token}</div>
            )}
            {!isResolved && stakeStats.minBond > 0n && (
              <div>Min bond: {formatAmount(stakeStats.minBond)} {token}</div>
            )}
          </div>
        </Card>
      )}

      {parsed.outcomes.length > 0 && (
        <Card className="p-4">
          <h3 className="text-sm font-medium text-muted-foreground mb-2">
            Outcomes
          </h3>
          <div className="flex flex-wrap gap-2">
            {parsed.outcomes.map((o) => {
              const isFinal = isResolved && finalLabel === o;
              const isLeading = !isResolved && leadingLabel === o;
              const outcomeStake = stakeStats?.perOutcome.find(
                (entry) => entry.label === o
              );
              return (
                <Badge
                  key={o}
                  variant={isFinal || isLeading ? "default" : "outline"}
                  className="max-w-full whitespace-normal break-words [overflow-wrap:anywhere]"
                >
                  {o}
                  {!isResolved &&
                  outcomeStake &&
                  outcomeStake.totalBond > 0n
                    ? ` · ${formatAmount(outcomeStake.totalBond)} ${token}`
                    : ""}
                  {!isResolved && isLeading ? " · leading" : ""}
                </Badge>
              );
            })}
          </div>
        </Card>
      )}

      {isResolved && finalLabel ? (
        <>
          <Card className="p-4 bg-green-50 dark:bg-green-950 border-green-200 dark:border-green-800">
            <div className="text-sm text-green-600 dark:text-green-300 mb-1">
              Final Answer
            </div>
            <div className="font-semibold text-green-800 dark:text-green-200 text-xl break-words [overflow-wrap:anywhere]">
              {finalLabel}
            </div>
          </Card>
          <ClaimWinningsCard
            token={token}
            questionId={questionId}
            finalAnswer={finalAnswer}
            parsed={parsed}
          />
        </>
      ) : (
        leadingLabel &&
        question.best_answer !==
          "0x0000000000000000000000000000000000000000000000000000000000000000" && (
          <Card className="p-4 bg-blue-50 dark:bg-blue-950 border-blue-200 dark:border-blue-800">
            <div className="text-sm text-blue-600 dark:text-blue-300 mb-1">
              Current leading answer
            </div>
            <div className="font-semibold text-blue-800 dark:text-blue-200 text-xl break-words [overflow-wrap:anywhere]">
              {leadingLabel}
            </div>
            {question.bond && Number(question.bond) > 0 && (
              <div className="text-xs text-blue-600/80 mt-2">
                Bond backing: {formatAmount(question.bond)} {token}
              </div>
            )}
            {isFinalizing && (
              <div className="text-xs text-blue-600 dark:text-blue-400 mt-2">
                If no higher bond is posted before finalization, this becomes the
                final result.
              </div>
            )}
          </Card>
        )
      )}

      {answerTimeline.length > 0 &&
        (isResolved ? (
          <Collapsible
            defaultOpen={false}
            trigger={`Answer history (${answerTimeline.length})`}
          >
            <ul className="space-y-2 text-sm">
              {answerTimeline.map((entry, idx) => (
                <li
                  key={`${entry.answerer}-${entry.created}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 pb-2 last:border-0 last:pb-0"
                >
                  <div className="min-w-0 flex-1">
                    <span className="font-medium break-words [overflow-wrap:anywhere]">
                      {entry.label ?? "Unknown answer"}
                    </span>
                    {entry.answerer && (
                      <span className="ml-2 text-xs text-muted-foreground font-mono">
                        {shortenAddress(entry.answerer)}
                      </span>
                    )}
                  </div>
                  <span className="text-muted-foreground text-xs">
                    {formatAmount(BigInt(entry.bond || "0"))}{" "}
                    {token}
                  </span>
                </li>
              ))}
            </ul>
          </Collapsible>
        ) : (
          <Card className="p-4">
            <h3 className="text-sm font-medium text-muted-foreground mb-3">
              Recent answers
            </h3>
            <ul className="space-y-2 text-sm">
              {answerTimeline.map((entry, idx) => (
                <li
                  key={`${entry.answerer}-${entry.created}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 pb-2 last:border-0 last:pb-0"
                >
                  <div className="min-w-0 flex-1">
                    <span className="font-medium break-words [overflow-wrap:anywhere]">
                      {entry.label ?? "Unknown answer"}
                    </span>
                    {entry.answerer && (
                      <span className="ml-2 text-xs text-muted-foreground font-mono">
                        {shortenAddress(entry.answerer)}
                      </span>
                    )}
                  </div>
                  <span className="text-muted-foreground text-xs">
                    {formatAmount(BigInt(entry.bond || "0"))}{" "}
                    {token}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        ))}

      {token === "ETH" && !isResolved && <p>Legacy ETH market. New predictions use USDC. Existing claims remain available after resolution.</p>}
      {token === "USDC" && canSubmitAnswer && (
        <Card className="p-6">
          <h2 className="text-lg font-bold mb-4">Place Your Bet</h2>
          <BetForm
            questionId={questionId}
            questionType={parsed.type as QuestionType}
            outcomes={parsed.outcomes}
            stakeStats={stakeStats}
            minBond={question.min_bond}
            leadingBond={question.bond}
            leadingAnswerHex={question.best_answer}
            openingTs={question.opening_ts}
          />
        </Card>
      )}

      {isScheduled && !isResolved && (
        <Card className="p-4 bg-muted/40">
          <div className="text-muted-foreground">
            Answers are not open yet. Answering opens once the market deadline passes on{" "}
            <strong>{formatUtcDeadline(Number(question.opening_ts))}</strong>.
          </div>
        </Card>
      )}

      {isPendingArbitration && !isResolved && (
        <Card className="p-4 bg-muted/40">
          <div className="text-muted-foreground">
            This prediction is currently in Kleros arbitration.
          </div>
        </Card>
      )}

      <ShareDialog
        open={shareOpen}
        onOpenChange={setShareOpen}
        videoTitle={parsed.title}
        videoId={questionId}
        shareUrlOverride={`/predict/${questionId}`}
        titleOverride={parsed.title}
        dialogTitle="Share Prediction"
        shareNoun="prediction"
      />
    </div>
  );
}
