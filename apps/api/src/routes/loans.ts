import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError, parseWith } from "../errors.ts";
import { newestFirst, paginate } from "../pagination.ts";
import {
  LoanListQuery,
  PageQuery,
  PositiveId,
  PrepareDefaultBody,
  PrepareLiquidateBody,
  PrepareRepayBody,
  type LoanView,
} from "../schemas.ts";
import {
  collateralValue,
  installmentViews,
  loadLoanRecord,
  readOracle,
  requireFreshOracle,
  requireProductStore,
  toBig,
  type ServiceContext,
} from "../service.ts";
import type { LoanRecord } from "../types.ts";
import { API_BASES, mount, mountPost } from "./surface.ts";
import { prepared } from "./market.ts";

const PrepareRepayAlias = PrepareRepayBody.extend({ loanId: PositiveId }).strict();
const PrepareDefaultAlias = PrepareDefaultBody.extend({ loanId: PositiveId }).strict();
const PrepareLiquidateAlias = PrepareLiquidateBody.extend({ loanId: PositiveId }).strict();

export async function registerLoanRoutes(app: FastifyInstance, ctx: ServiceContext): Promise<void> {
  const { config, store, chain, now } = ctx;
  const loanContract = config.contracts.InstallmentLoan;
  const pool = config.contracts.LiquidationPool;
  const zero = "0x0000000000000000000000000000000000000000";

  /* ---------------------------------------------------------------- */
  /* GET /liquidation/summary                                         */
  /* ---------------------------------------------------------------- */
  mount(app, API_BASES, "/liquidation/summary", async () => {
    requireProductStore(ctx);
    const loans = await store.listLoans();
    const liquidated = loans.filter((loan) => loan.status === "LIQUIDATED");
    const totalRecovered = liquidated
      .reduce((sum, loan) => sum + (loan.recovery ? toBig(loan.recovery) : 0n), 0n)
      .toString();
    const totalBadDebt = liquidated
      .reduce((sum, loan) => sum + (loan.badDebt ? toBig(loan.badDebt) : 0n), 0n)
      .toString();
    const oracle = await readOracle(ctx).catch(() => null);
    return {
      pool: pool ?? null,
      totalRecovered,
      totalBadDebt,
      liquidatedLoanCount: liquidated.length,
      // The projection does not carry a liquidation timestamp; the loans page
      // treats null as "None" instead of inventing one.
      lastLiquidationAt: null,
      oracle: oracle ? { stale: !oracle.fresh, ageSeconds: oracle.ageSeconds ?? 0 } : null,
    };
  });

  const prepareRepay = async (loanId: string, body: z.infer<typeof PrepareRepayBody>) => {
    const record = await loadLoanRecord(ctx, loanId);
    if (record.status !== "ACTIVE") {
      throw new AppError("loan_not_active", `Loan ${record.loanId} is ${record.status}.`);
    }
    if (now() > record.nextDue + record.graceSeconds) {
      throw new AppError(
        "payment_window_closed",
        `Loan ${record.loanId} payment window closed at ${record.nextDue + record.graceSeconds}.`,
        { loanId: record.loanId, windowClosedAt: record.nextDue + record.graceSeconds },
      );
    }
    if (record.borrower.toLowerCase() !== body.payer.toLowerCase()) {
      throw new AppError("not_borrower", "Only the borrower can repay this loan.");
    }
    const next = record.schedule.find((row) => row.paidAt === null);
    if (!next) throw new AppError("loan_not_active", "The schedule has no unpaid installment.");
    const amount = body.amount ?? next.amount;
    if (toBig(amount) !== toBig(next.amount)) {
      throw new AppError(
        "repayment_amount_mismatch",
        "Repayment amount must equal the scheduled amount.",
        { expected: next.amount, received: amount },
      );
    }
    const approvals = [];
    if (config.loanAsset.address !== zero) {
      approvals.push({
        token: config.loanAsset.address,
        spender: loanContract as `0x${string}`,
        amount,
        reason: "exact installment",
      });
    }
    const remaining = record.schedule
      .filter((row) => row.paidAt === null && row.index > next.index)
      .reduce((sum, row) => sum + toBig(row.amount), 0n);
    const after = {
      paidCount: Math.min(record.installmentCount, record.paidCount + 1),
      remainingObligation: remaining.toString(),
      nextDueAt: record.schedule.find((row) => row.index === next.index + 1)?.dueAt ?? null,
      collateralReleased: record.paidCount + 1 === record.installmentCount,
    };
    return {
      ...prepared({
        action: "loan.payInstallment",
        ctx,
        to: loanContract,
        contract: "InstallmentLoan",
        functionName: "payInstallment",
        args: [record.loanId],
        approvals,
      }),
      loanId: record.loanId,
      installmentIndex: next.index,
      amount,
      principal: next.principal,
      interest: next.interest,
      dueAt: next.dueAt,
      graceEndsAt: next.graceEndsAt,
      after,
    };
  };

  const prepareDefault = async (loanId: string) => {
    const record = await loadLoanRecord(ctx, loanId);
    if (record.status !== "ACTIVE") {
      throw new AppError("loan_not_active", `Loan ${record.loanId} is ${record.status}.`);
    }
    if (now() <= record.nextDue + record.graceSeconds) {
      throw new AppError("not_overdue", `Loan ${record.loanId} is not overdue yet.`, {
        loanId: record.loanId,
        windowClosedAt: record.nextDue + record.graceSeconds,
      });
    }
    return {
      ...prepared({
        action: "loan.markDefault",
        ctx,
        to: loanContract,
        contract: "InstallmentLoan",
        functionName: "markDefault",
        args: [record.loanId],
      }),
      loanId: record.loanId,
      overdueSince: record.nextDue + record.graceSeconds,
      outstandingObligation: record.outstandingObligation,
    };
  };

  const prepareLiquidate = async (loanId: string) => {
    const record = await loadLoanRecord(ctx, loanId);
    if (record.status !== "ACTIVE" && record.status !== "DEFAULTED") {
      throw new AppError("loan_not_liquidatable", `Loan ${record.loanId} is ${record.status}.`);
    }
    const oracle = await requireFreshOracle(ctx);
    const value = collateralValue(record.collateral, oracle.price ?? "0");
    if (record.status === "ACTIVE") {
      const ratio =
        toBig(value) === 0n
          ? 20_000n
          : (toBig(record.outstandingObligation) * 10_000n) / toBig(value);
      if (ratio <= BigInt(config.schedule.liquidationThresholdBps)) {
        throw new AppError(
          "liquidation_healthy",
          "The loan is still above the liquidation threshold.",
          { thresholdBps: config.schedule.liquidationThresholdBps },
        );
      }
    }
    const haircutBps = (await chain.poolHaircutBps().catch(() => null)) ?? 1_000;
    const poolProceeds = (toBig(value) * BigInt(10_000 - haircutBps)) / 10_000n;
    const outstanding = toBig(record.outstandingObligation);
    const recovery = poolProceeds < outstanding ? poolProceeds : outstanding;
    const badDebt = outstanding - recovery;
    const projectedSurplus = poolProceeds > outstanding ? poolProceeds - outstanding : 0n;
    let poolLiquidity = "0";
    const poolAddress = pool ?? zero;
    if (pool) {
      const liquidity = await chain.poolLiquidity().catch(() => null);
      poolLiquidity = liquidity ?? "0";
      if (toBig(poolLiquidity) < poolProceeds) {
        throw new AppError(
          "liquidation_pool_insufficient",
          "The liquidation pool cannot cover the discounted collateral.",
          { poolLiquidity, required: poolProceeds.toString() },
        );
      }
    }
    return {
      ...prepared({
        action: "loan.liquidate",
        ctx,
        to: loanContract,
        contract: "InstallmentLoan",
        functionName: "liquidate",
        args: [record.loanId],
      }),
      loanId: record.loanId,
      outstanding: outstanding.toString(),
      collateral: record.collateral,
      collateralValue: value,
      poolProceeds: poolProceeds.toString(),
      projectedRecovery: recovery.toString(),
      projectedBadDebt: badDebt.toString(),
      projectedSurplus: projectedSurplus.toString(),
      poolAddress,
      poolLiquidity,
      thresholdBps: config.schedule.liquidationThresholdBps,
    };
  };

  /* ---------------------------------------------------------------- */
  /* Reads                                                            */
  /* ---------------------------------------------------------------- */
  mount(app, API_BASES, "/loans", async (request, reply) => {
    const query = parseWith(LoanListQuery, request.query);
    requireProductStore(ctx);
    const records = await store.listLoans();
    const filtered = records.filter((record) => {
      if (query.borrower && record.borrower.toLowerCase() !== query.borrower.toLowerCase()) {
        return false;
      }
      if (query.vault && record.vault.toLowerCase() !== query.vault.toLowerCase()) return false;
      if (query.status && record.status !== query.status) return false;
      if (query.overdue) {
        const overdue = record.status === "ACTIVE" && now() > record.nextDue + record.graceSeconds;
        if (!overdue) return false;
      }
      return true;
    });
    const ordered =
      query.sort === "due_soon"
        ? [...filtered].sort((a, b) => a.nextDue - b.nextDue)
        : query.sort === "largest"
          ? [...filtered].sort((a, b) => (toBig(a.principal) < toBig(b.principal) ? 1 : -1))
          : newestFirst(filtered, (record) => record.startedAt, (record) => record.loanId);
    const page = paginate(ordered, {
      cursor: query.cursor,
      scope: "loans",
      limit: query.limit,
      id: (record) => record.loanId,
    });
    const block = chain.available ? await chain.blockNumber().catch(() => "0") : "0";
    reply.header("cache-control", "public, max-age=5");
    const items = page.items.map((record) => ({
      ...toLoanView(ctx, record),
      schedule: installmentViews(record, now()),
    }));
    return {
      items,
      loans: items,
      nextCursor: page.nextCursor,
      asOfBlock: block,
      stale: false,
    };
  });

  mount(app, API_BASES, "/loans/:id", async (request, reply) => {
    const params = request.params as { id: string };
    parseWith(PositiveId, params.id);
    requireProductStore(ctx);
    const record = await loadLoanRecord(ctx, params.id);
    const schedule = installmentViews(record, now());
    const lastPayment =
      record.payments.length === 0 ? null : record.payments[record.payments.length - 1]!;
    const oracle = await readOracle(ctx).catch(() => null);
    const collateralValueRaw =
      oracle && oracle.price !== null && oracle.fresh
        ? collateralValue(record.collateral, oracle.price)
        : null;
    const liquidatable =
      record.status === "DEFAULTED" ||
      (record.status === "ACTIVE" &&
        collateralValueRaw !== null &&
        toBig(collateralValueRaw) > 0n &&
        (toBig(record.outstandingObligation) * 10_000n) / toBig(collateralValueRaw) >
          BigInt(config.schedule.liquidationThresholdBps));
    const reason =
      record.status === "REPAID"
        ? "repaid"
        : record.status === "LIQUIDATED"
          ? "liquidated"
          : record.status === "DEFAULTED"
            ? "defaulted"
            : oracle === null || !oracle.fresh
              ? "oracle_stale"
              : liquidatable
                ? "undercollateralized"
                : "healthy";
    reply.header("cache-control", "public, max-age=5");
    const loan = toLoanView(ctx, record);
    return {
      loan: { ...loan, schedule },
      schedule,
      lastPayment,
      liquidation: {
        liquidatable: oracle !== null && oracle.fresh && liquidatable,
        reason,
        thresholdBps: config.schedule.liquidationThresholdBps,
        collateralValue: collateralValueRaw,
      },
    };
  });

  mount(app, API_BASES, "/loans/:id/schedule", async (request) => {
    const params = request.params as { id: string };
    parseWith(PositiveId, params.id);
    requireProductStore(ctx);
    const record = await loadLoanRecord(ctx, params.id);
    const schedule = installmentViews(record, now());
    const principal = schedule.reduce((sum, row) => sum + toBig(row.principal), 0n);
    const interest = schedule.reduce((sum, row) => sum + toBig(row.interest), 0n);
    const amount = schedule.reduce((sum, row) => sum + toBig(row.amount), 0n);
    const paid = schedule
      .filter((row) => row.paidAt !== null)
      .reduce((sum, row) => sum + toBig(row.amount), 0n);
    return {
      loanId: record.loanId,
      intervalSeconds: config.schedule.intervalSeconds,
      graceSeconds: record.graceSeconds,
      schedule,
      totals: {
        principal: principal.toString(),
        interest: interest.toString(),
        amount: amount.toString(),
        paid: paid.toString(),
        outstanding: (amount - paid).toString(),
      },
    };
  });

  mount(app, API_BASES, "/loans/:id/payments", async (request) => {
    const params = request.params as { id: string };
    parseWith(PositiveId, params.id);
    const query = parseWith(PageQuery, request.query ?? {});
    requireProductStore(ctx);
    const record = await loadLoanRecord(ctx, params.id);
    const ordered = newestFirst(
      record.payments,
      (payment) => payment.paidAt,
      (payment) => String(payment.installmentIndex),
    );
    const page = paginate(ordered, {
      cursor: query.cursor,
      scope: "loan.payments",
      limit: query.limit,
      id: (payment) => String(payment.installmentIndex),
    });
    const block = chain.available ? await chain.blockNumber().catch(() => "0") : "0";
    return { items: page.items, nextCursor: page.nextCursor, asOfBlock: block };
  });

  /* ---------------------------------------------------------------- */
  /* Prepared actions — plan paths                                    */
  /* ---------------------------------------------------------------- */
  mountPost(app, API_BASES, "/loans/:id/prepare-repayment", async (request) => {
    const params = request.params as { id: string };
    parseWith(PositiveId, params.id);
    return prepareRepay(params.id, parseWith(PrepareRepayBody, request.body));
  });
  mountPost(app, API_BASES, "/loans/:id/prepare-default", async (request) => {
    const params = request.params as { id: string };
    parseWith(PositiveId, params.id);
    parseWith(PrepareDefaultBody, request.body);
    return prepareDefault(params.id);
  });
  mountPost(app, API_BASES, "/loans/:id/prepare-liquidation", async (request) => {
    const params = request.params as { id: string };
    parseWith(PositiveId, params.id);
    parseWith(PrepareLiquidateBody, request.body);
    return prepareLiquidate(params.id);
  });

  /* ---------------------------------------------------------------- */
  /* Prepared actions — brief paths                                   */
  /* ---------------------------------------------------------------- */
  mountPost(app, API_BASES, "/loans/prepare/repay", async (request) => {
    const body = parseWith(PrepareRepayAlias, request.body);
    return prepareRepay(body.loanId, body);
  });
  mountPost(app, API_BASES, "/loans/prepare/default", async (request) => {
    const body = parseWith(PrepareDefaultAlias, request.body);
    return prepareDefault(body.loanId);
  });
  mountPost(app, API_BASES, "/loans/prepare/liquidate", async (request) => {
    const body = parseWith(PrepareLiquidateAlias, request.body);
    return prepareLiquidate(body.loanId);
  });
}

function toLoanView(ctx: ServiceContext, record: LoanRecord): LoanView {
  const now = ctx.now();
  const paymentWindowClosed =
    record.status === "ACTIVE" && now > record.nextDue + record.graceSeconds;
  const terminal = record.status === "REPAID" || record.status === "LIQUIDATED";
  const next = record.schedule.find((row) => row.paidAt === null);
  return {
    loanId: record.loanId,
    requestId: record.requestId,
    chainId: record.chainId,
    borrower: record.borrower,
    vault: record.vault,
    txHash: record.createdTxHash ?? null,
    loanToken: record.loanToken,
    collateralToken: record.collateralToken,
    principal: record.principal,
    aprBps: record.aprBps,
    installmentCount: record.installmentCount,
    installment: record.installment,
    finalInstallment: record.finalInstallment,
    total: record.total,
    collateral: record.collateral,
    paidCount: record.paidCount,
    paid: record.paid,
    principalPaid: record.principalPaid,
    interestPaid: record.interestPaid,
    outstandingPrincipal: terminal ? "0" : record.outstandingPrincipal,
    outstandingObligation: terminal ? "0" : record.outstandingObligation,
    startedAt: record.startedAt,
    nextDue: record.nextDue,
    amountDue: terminal ? "0" : (next?.amount ?? record.amountDue),
    graceSeconds: record.graceSeconds,
    paymentWindowClosed,
    payable: record.status === "ACTIVE" && !paymentWindowClosed,
    status: record.status,
    recovery: record.recovery,
    badDebt: record.badDebt,
    asOfBlock: "0",
    stale: false,
  };
}