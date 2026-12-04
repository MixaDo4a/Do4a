import { redirect } from "next/navigation";
import { DashboardView, type ClosedShiftDashboardItem, type DashboardData, type StoreMonthlyMetric } from "@/components/dashboard-view";
import { ChecklistDashboardView } from "@/components/checklist-dashboard-view";
import { groupDashboardRows, indexDashboardParticipants } from "@/lib/dashboard-row-indexes";
import { getAccessibleStores, getCurrentEmployeeScope } from "@/lib/auth/stores";
import { getCurrentRoleCodes, hasAnyRole } from "@/lib/auth/roles";
import { summarizeDashboardChecks } from "@/lib/payroll/dashboard-check-metrics";
import { loadAcademyPayLevels } from "@/lib/payroll/academy-level.server";
import { forecastStorePlan } from "@/lib/store-plan-forecast";
import { isRetailStoreForMotivation } from "@/lib/store-motivation";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type PageProps = { searchParams: Promise<{
  period?: string; overviewPeriod?: string; employeesPeriod?: string; storesPeriod?: string; goalsPeriod?: string; shiftsPeriod?: string;
  mainTab?: string; tab?: string; message?: string; detail?: string;
}> };
type Relation<T> = T | T[] | null;
type StoreRow = { id: string; name: string; city: string; timezone: string | null; workday_start_time: string | null; workday_end_time: string | null };
type ReportRow = {
  cash_revenue: number | string; card_revenue: number | string; cash_returns: number | string; card_returns: number | string;
  net_revenue: number | string | null; receipt_count: number | null; items_sold_count: number | null;
};
type ShiftRow = {
  id: string; store_id: string; shift_date: string; status: string; opened_at: string; closed_at: string | null; is_erroneous: boolean;
  shift_closing_reports: Relation<ReportRow>;
  shift_participants: Array<{
    employee_id: string; participant_role: string;
    employees: Relation<{ id: string; full_name: string }>;
    shift_work_times: Relation<{ paid_hours: number | string | null; confirmed_at: string | null }>;
  }>;
};
type TaskRow = {
  id: string; store_id: string; assignee_employee_id: string | null; title: string; status: string;
  created_at: string; due_at: string | null; completed_at: string | null;
};
type ChecklistRow = { id: string; store_id: string; employee_id: string; average_score: number | string; submitted_at: string };
type MissingChecklistEmployee = { id: string; name: string; storeIds: string[]; stores: string[] };
type ChecklistCoverageShiftRow = {
  store_id: string;
  status: string;
  is_erroneous: boolean;
  shift_participants: Array<{
    employee_id: string;
    employees: Relation<{ full_name: string }>;
  }>;
};
type ScheduleRow = { id: string; store_id: string; employee_id: string; shift_date: string; status: string };
type CashRow = { store_id: string; cash_amount: number | string; created_at: string };
type AssignmentRow = {
  employee_id: string; store_id: string; valid_from: string; valid_to: string | null;
  employees: Relation<{ id: string; full_name: string; is_active: boolean }>;
};
type PayrollRow = {
  employee_id: string; total_payout_amount: number | string; sales_pay_amount: number | string;
  plan_bonus_amount: number | string; base_salary_amount: number | string; manual_bonus_amount: number | string;
  advance_amount: number | string; expiration_writeoff_amount: number | string; inventory_loss_amount: number | string;
  product_writeoff_amount: number | string; calculation_snapshot: Record<string, unknown> | null;
};
type PayrollAdjustmentRow = { employee_id: string; adjustment_type: string; amount: number | string };
type PageResult<T> = { data: T[] | null; error: { message: string } | null };
type StoreDetailRow = StoreRow & { status: string };
type PlanRow = {
  store_id: string; sales_plan_amount: number | string;
  average_check_target: number | string | null; check_depth_target: number | string | null;
  is_auto_generated: boolean;
};
type HistoricalMonthRow = {
  store_id: string; period_start: string; revenue_amount: number | string; returns_amount: number | string;
  receipt_count: number; items_sold_count: number | null; active_days: number;
  missing_revenue_days: number; missing_receipt_days: number; missing_item_days: number;
  seasonality_coefficient: number | string | null;
};
type HistoricalDayRow = {
  store_id: string; sales_date: string; revenue_amount: number | string; returns_amount: number | string;
  receipt_count: number; items_sold_count: number; nonzero_turnover_shifts: number;
};
type MonthlyReportRow = {
  gross_revenue: number | string | null; cash_revenue: number | string | null; card_revenue: number | string | null;
  cash_returns: number | string | null; card_returns: number | string | null; receipt_count: number | null; items_sold_count: number | null;
};
type MonthlyShiftRow = {
  store_id: string; shift_date: string; status: string; is_erroneous: boolean;
  shift_closing_reports: Relation<MonthlyReportRow>;
};
type YearPlanRow = { store_id: string; period_start: string; sales_plan_amount: number | string };

const PAGE_SIZE = 1000;

function one<T>(value: Relation<T>): T | null {
  return Array.isArray(value) ? value[0] ?? null : value;
}

async function fetchPages<T>(
  build: (from: number, to: number) => PromiseLike<PageResult<T>>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await build(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) return rows;
  }
}

function validPeriod(period?: string) {
  return period && /^\d{4}-(0[1-9]|1[0-2])$/.test(period) ? period : new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Vladivostok", year: "numeric", month: "2-digit",
  }).format(new Date());
}

function addMonths(period: string, amount: number) {
  const [year, month] = period.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1 + amount, 1)).toISOString().slice(0, 7);
}

function asNumber(value: number | string | null | undefined) {
  return Number(value ?? 0);
}

function localDateAt(value: string | null, timeZone: string) {
  if (!value) return null;
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(value));
  const get = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export default async function DashboardPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const fallbackPeriod = validPeriod(params.period);
  const currentMonth = validPeriod();
  const periods = {
    overview: validPeriod(params.overviewPeriod ?? fallbackPeriod),
    employees: validPeriod(params.employeesPeriod ?? fallbackPeriod),
    stores: validPeriod(params.storesPeriod ?? fallbackPeriod),
    goals: validPeriod(params.goalsPeriod ?? addMonths(currentMonth, 1)),
    shifts: validPeriod(params.shiftsPeriod ?? fallbackPeriod),
  };
  const mainTab = params.mainTab === "stores" ? "stores" : "overview";
  const storeTab = params.tab === "stores" || params.tab === "goals" || params.tab === "shifts" ? params.tab : "employees";
  const period = mainTab === "overview" ? periods.overview : periods[storeTab];
  const periodStart = `${period}-01`;
  const periodEnd = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const nextMonth = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 1)).toISOString().slice(0, 10);
  const queryStart = new Date(Date.parse(`${periodStart}T00:00:00Z`) - 86_400_000).toISOString();
  const queryEnd = new Date(Date.parse(`${nextMonth}T00:00:00Z`) + 86_400_000).toISOString();
  const currentYear = Number(currentMonth.slice(0, 4));
  const yearStart = `${Math.min(Number(period.slice(0, 4)) - 1, currentYear - 1)}-01-01`;
  const nextYear = `${Math.max(Number(period.slice(0, 4)) + 1, currentYear + 1)}-01-01`;
  const nextPlanPeriod = addMonths(currentMonth, 1);
  const nextPlanStart = `${nextPlanPeriod}-01`;
  const nextPlanEnd = new Date(Date.UTC(Number(nextPlanPeriod.slice(0, 4)), Number(nextPlanPeriod.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { roles } = await getCurrentRoleCodes(supabase, user);
  const reviewerOnly = roles.includes("auditor") && !roles.some((role) => ["store_manager", "super_admin", "developer"].includes(role));
  const canDepositVault = roles.includes("store_manager") || roles.includes("super_admin");
  const canWithdrawVault = roles.includes("super_admin");
  if (!hasAnyRole(roles, ["store_manager", "auditor", "super_admin", "developer"])) redirect("/");

  const [accessibleStores, vaultBalanceResult, employeeScope] = await Promise.all([
    getAccessibleStores(supabase),
    supabase.rpc("get_vault_cash_balance"),
    getCurrentEmployeeScope(),
  ]);
  const vaultBalance = vaultBalanceResult.error || vaultBalanceResult.data === null
    ? null
    : Number(vaultBalanceResult.data);
  const stores = accessibleStores
    .filter((store) => store.status !== "archived" && isRetailStoreForMotivation(store.name));
  const storeIds = stores.map((store) => store.id);
  if (reviewerOnly) {
    const [coverageShifts, submittedChecklists] = storeIds.length ? await Promise.all([
      fetchPages<ChecklistCoverageShiftRow>((from, to) => supabase.from("shifts")
        .select("store_id, status, is_erroneous, shift_participants(employee_id, employees(full_name))")
        .in("store_id", storeIds).gte("shift_date", periodStart).lt("shift_date", nextMonth)
        .in("status", ["opened", "closed", "auto_closed", "correction_required"])
        .eq("is_erroneous", false).range(from, to).returns<ChecklistCoverageShiftRow[]>()),
      fetchPages<{ employee_id: string; average_score: number | string }>((from, to) => supabase.from("checklist_submissions")
        .select("employee_id, average_score").in("store_id", storeIds).eq("period_month", periodStart)
        .range(from, to).returns<{ employee_id: string; average_score: number | string }[]>()),
    ]) : [[], []] as [ChecklistCoverageShiftRow[], { employee_id: string; average_score: number | string }[]];
    const checkedIds = new Set(submittedChecklists.map((row) => row.employee_id));
    const missing = new Map<string, { name: string; storeIds: Set<string> }>();
    for (const shift of coverageShifts) {
      if (shift.is_erroneous) continue;
      for (const participant of shift.shift_participants) {
        if (checkedIds.has(participant.employee_id)) continue;
        const employee = one(participant.employees);
        if (!employee) continue;
        const item = missing.get(participant.employee_id) ?? { name: employee.full_name, storeIds: new Set<string>() };
        item.storeIds.add(shift.store_id);
        missing.set(participant.employee_id, item);
      }
    }
    const missingEmployees = [...missing.entries()].map(([id, employee]) => ({
      id,
      name: employee.name,
      stores: [...employee.storeIds].map((storeId) => stores.find((store) => store.id === storeId)?.name ?? "").filter(Boolean),
    })).sort((left, right) => left.name.localeCompare(right.name, "ru"));
    const averageScore = submittedChecklists.length
      ? submittedChecklists.reduce((sum, row) => sum + asNumber(row.average_score), 0) / submittedChecklists.length
      : null;
    return <ChecklistDashboardView period={period} submittedCount={submittedChecklists.length} averageScore={averageScore} missingEmployees={missingEmployees} vaultBalance={vaultBalance} />;
  }
  if (!storeIds.length) {
    return <DashboardView initialPeriod={period} periods={periods} initialMainTab={mainTab} initialStoreTab={storeTab} stores={[]} storeMetrics={[]} employeeMetrics={[]} missingChecklistEmployees={[]} closedShifts={[]} closedShiftParentCity="Все города" openShifts={0} vaultBalance={vaultBalance} canDepositVault={canDepositVault} canWithdrawVault={canWithdrawVault} message={params.message} detail={params.detail} />;
  }

  const [storeDetailsResult, plansResult, nextPlanRowsResult, shiftRows, taskRows, checklistRows, scheduleRows, cashRows, assignments, payrollPeriod, historicalRowsResult, historicalDayRows, yearlyShiftRows, yearPlansResult] = await Promise.all([
    supabase.from("stores").select("id, name, city, timezone, workday_start_time, workday_end_time, status").in("id", storeIds).returns<StoreDetailRow[]>(),
    supabase.from("store_sales_plans").select("store_id, sales_plan_amount, average_check_target, check_depth_target, is_auto_generated").eq("period_start", periodStart).eq("period_end", periodEnd).in("store_id", storeIds).returns<PlanRow[]>(),
    supabase.from("store_sales_plans").select("store_id, sales_plan_amount, average_check_target, check_depth_target, is_auto_generated").eq("period_start", nextPlanStart).eq("period_end", nextPlanEnd).in("store_id", storeIds).returns<PlanRow[]>(),
    fetchPages<ShiftRow>((from, to) => supabase.from("shifts")
      .select("id, store_id, shift_date, status, opened_at, closed_at, is_erroneous, shift_closing_reports(cash_revenue, card_revenue, cash_returns, card_returns, net_revenue, receipt_count, items_sold_count), shift_participants(employee_id, participant_role, employees(id, full_name), shift_work_times(paid_hours, confirmed_at))")
      .in("store_id", storeIds).gte("shift_date", periodStart).lt("shift_date", nextMonth)
      .order("shift_date").range(from, to).returns<ShiftRow[]>()),
    fetchPages<TaskRow>((from, to) => supabase.from("tasks")
      .select("id, store_id, assignee_employee_id, title, status, created_at, due_at, completed_at")
      .in("store_id", storeIds)
      .or(`and(created_at.gte.${queryStart},created_at.lt.${queryEnd}),and(due_at.gte.${queryStart},due_at.lt.${queryEnd})`)
      .order("created_at").range(from, to).returns<TaskRow[]>()),
    fetchPages<ChecklistRow>((from, to) => supabase.from("checklist_submissions")
      .select("id, store_id, employee_id, average_score, submitted_at")
      .in("store_id", storeIds).eq("period_month", periodStart)
      .order("submitted_at").range(from, to).returns<ChecklistRow[]>()),
    fetchPages<ScheduleRow>((from, to) => supabase.from("schedules")
      .select("id, store_id, employee_id, shift_date, status")
      .in("store_id", storeIds).gte("shift_date", periodStart).lt("shift_date", nextMonth)
      .order("shift_date").range(from, to).returns<ScheduleRow[]>()),
    Promise.all(storeIds.map((storeId) => supabase.from("store_cash_counts").select("store_id, cash_amount, created_at")
      .eq("store_id", storeId).order("created_at", { ascending: false }).limit(1).maybeSingle<CashRow>())),
    fetchPages<AssignmentRow>((from, to) => supabase.from("employee_store_assignments")
      .select("employee_id, store_id, valid_from, valid_to, employees(id, full_name, is_active)")
      .in("store_id", storeIds).lte("valid_from", periodEnd)
      .or(`valid_to.is.null,valid_to.gte.${periodStart}`)
      .range(from, to).returns<AssignmentRow[]>()),
    supabase.from("payroll_periods").select("id").eq("period_month", periodStart).maybeSingle<{ id: string }>(),
    fetchPages<HistoricalMonthRow>((from, to) => supabase.from("store_monthly_historical_analytics")
      .select("store_id, period_start, revenue_amount, returns_amount, receipt_count, items_sold_count, active_days, missing_revenue_days, missing_receipt_days, missing_item_days, seasonality_coefficient")
      .in("store_id", storeIds).order("period_start").range(from, to).returns<HistoricalMonthRow[]>()),
    fetchPages<HistoricalDayRow>((from, to) => supabase.from("store_daily_historical_analytics")
      .select("store_id, sales_date, revenue_amount, returns_amount, receipt_count, items_sold_count, nonzero_turnover_shifts")
      .in("store_id", storeIds).gte("sales_date", periodStart).lt("sales_date", nextMonth)
      .order("sales_date").range(from, to).returns<HistoricalDayRow[]>()),
    fetchPages<MonthlyShiftRow>((from, to) => supabase.from("shifts")
      .select("store_id, shift_date, status, is_erroneous, shift_closing_reports(gross_revenue, cash_revenue, card_revenue, cash_returns, card_returns, receipt_count, items_sold_count)")
      .in("store_id", storeIds).gte("shift_date", yearStart).lt("shift_date", nextYear)
      .order("shift_date").range(from, to).returns<MonthlyShiftRow[]>()),
    supabase.from("store_sales_plans").select("store_id, period_start, sales_plan_amount")
      .in("store_id", storeIds).gte("period_start", yearStart).lt("period_start", nextYear).returns<YearPlanRow[]>(),
  ]);

  if (storeDetailsResult.error) throw new Error(storeDetailsResult.error.message);
  if (plansResult.error) throw new Error(plansResult.error.message);
  if (nextPlanRowsResult.error) throw new Error(nextPlanRowsResult.error.message);
  const cashCountError = cashRows.find((result) => result.error)?.error;
  if (cashCountError) throw new Error(cashCountError.message);
  if (payrollPeriod.error) throw new Error(payrollPeriod.error.message);
  if (yearPlansResult.error) throw new Error(yearPlansResult.error.message);
  const storeDetails = storeDetailsResult.data ?? [];
  const storeById = new Map(storeDetails.map((store) => [store.id, store]));
  const relevantShiftRows = shiftRows.filter((shift) => !(storeById.get(shift.store_id)?.name === "Урбан" && shift.shift_date < "2026-08-01"));
  const closedShiftItems: ClosedShiftDashboardItem[] = relevantShiftRows
    .filter((shift) => shift.status === "closed" || shift.status === "auto_closed")
    .map((shift) => {
      const store = storeById.get(shift.store_id);
      const report = one(shift.shift_closing_reports);
      return {
        id: shift.id,
        storeId: shift.store_id,
        storeName: store?.name ?? "Магазин",
        city: store?.city ?? "Без города",
        shiftDate: shift.shift_date,
        status: shift.status as "closed" | "auto_closed",
        closedAt: shift.closed_at,
        isErroneous: shift.is_erroneous,
        employees: shift.shift_participants.map((participant) => one(participant.employees)?.full_name).filter((name): name is string => Boolean(name)),
        netRevenue: report ? asNumber(report.net_revenue) : null,
        receiptCount: report?.receipt_count ?? null,
        itemsSoldCount: report?.items_sold_count ?? null,
      };
    })
    .sort((left, right) => right.shiftDate.localeCompare(left.shiftDate) || left.storeName.localeCompare(right.storeName, "ru"));
  const dailyHistoryByStore = new Map<string, HistoricalDayRow[]>();
  for (const row of historicalDayRows) {
    const dailyRows = dailyHistoryByStore.get(row.store_id) ?? [];
    dailyRows.push(row);
    dailyHistoryByStore.set(row.store_id, dailyRows);
  }
  const planByStore = new Map((plansResult.data ?? []).map((plan) => [plan.store_id, plan]));
  const currentOpenQuery = await supabase.from("shifts").select("id", { count: "exact", head: true })
    .in("store_id", storeIds).in("status", ["opened", "correction_required"]);
  if (currentOpenQuery.error) throw new Error(currentOpenQuery.error.message);

  const employeeMap = new Map<string, { id: string; name: string; stores: Set<string> }>();
  for (const assignment of assignments) {
    const employee = one(assignment.employees);
    if (!employee?.is_active || assignment.valid_from > periodEnd || (assignment.valid_to && assignment.valid_to < periodStart)) continue;
    const value = employeeMap.get(employee.id) ?? { id: employee.id, name: employee.full_name, stores: new Set<string>() };
    value.stores.add(assignment.store_id);
    employeeMap.set(employee.id, value);
  }
  for (const shift of relevantShiftRows) for (const participant of shift.shift_participants) {
    const person = one(participant.employees);
    if (!person) continue;
    const value = employeeMap.get(person.id) ?? { id: person.id, name: person.full_name, stores: new Set<string>() };
    value.stores.add(shift.store_id);
    employeeMap.set(person.id, value);
  }

  const employeeIds = [...employeeMap.keys()];
  const payrollRows = payrollPeriod.data?.id && employeeIds.length
    ? await fetchPages<PayrollRow>((from, to) => supabase.from("payroll_entries")
      .select("employee_id, total_payout_amount, sales_pay_amount, plan_bonus_amount, base_salary_amount, manual_bonus_amount, advance_amount, expiration_writeoff_amount, inventory_loss_amount, product_writeoff_amount, calculation_snapshot")
      .in("employee_id", employeeIds).eq("payroll_period_id", payrollPeriod.data!.id)
      .range(from, to).returns<PayrollRow[]>())
    : [];
  const payrollAdjustments = payrollPeriod.data?.id && employeeIds.length
    ? await fetchPages<PayrollAdjustmentRow>((from, to) => supabase.from("payroll_adjustments")
      .select("employee_id, adjustment_type, amount")
      .eq("period_month", periodStart).in("employee_id", employeeIds)
      .range(from, to).returns<PayrollAdjustmentRow[]>())
    : [];
  const productAdjustmentByEmployee = new Map<string, number>();
  for (const adjustment of payrollAdjustments) {
    if (adjustment.adjustment_type !== "product") continue;
    productAdjustmentByEmployee.set(
      adjustment.employee_id,
      (productAdjustmentByEmployee.get(adjustment.employee_id) ?? 0) + asNumber(adjustment.amount),
    );
  }
  const canReadAcademyLevel = roles.some((role) => ["super_admin", "developer"].includes(role));
  let levels = new Map<string, { level: number | null }>();
  if (canReadAcademyLevel) {
    try {
      levels = await loadAcademyPayLevels(supabase, employeeIds, periodStart);
    } catch {
      levels = new Map();
    }
  }
  const lastCashByStore = new Map<string, CashRow>();
  for (const result of cashRows) if (result.data) lastCashByStore.set(result.data.store_id, result.data);
  const payrollByEmployee = new Map(payrollRows.map((row) => [row.employee_id, row]));
  const historyByStore = new Map<string, Map<string, StoreMonthlyMetric>>();
  const planByStoreMonth = new Map((yearPlansResult.data ?? []).map((row) => [`${row.store_id}:${row.period_start.slice(0, 7)}`, asNumber(row.sales_plan_amount)]));
  for (const row of historicalRowsResult) {
    const period = row.period_start.slice(0, 7);
    const key = `${row.store_id}:${period}`;
    const revenue = asNumber(row.revenue_amount);
    const receipts = Number(row.receipt_count || 0);
    const itemsSold = Number(row.items_sold_count ?? 0);
    const missingRevenue = Number(row.missing_revenue_days || 0);
    const missingReceipts = Number(row.missing_receipt_days || 0);
    const missingItems = Number(row.missing_item_days || 0);
    const month: StoreMonthlyMetric = {
      period, revenue, returns: asNumber(row.returns_amount), receipts, itemsSold,
      averageCheck: receipts > 0 && !missingRevenue && !missingReceipts ? (revenue - asNumber(row.returns_amount)) / receipts : null,
      checkDepth: receipts > 0 && row.items_sold_count !== null && !missingReceipts && !missingItems ? itemsSold / receipts : null,
      salesPlan: planByStoreMonth.get(key) ?? null,
      seasonality: row.seasonality_coefficient == null ? null : asNumber(row.seasonality_coefficient),
      activeDays: Number(row.active_days || 0), missingRevenue, missingReceipts, missingItems,
      missingItemsUnit: "дн.", source: "cash-sheet",
    };
    const months = historyByStore.get(row.store_id) ?? new Map<string, StoreMonthlyMetric>();
    months.set(period, month);
    historyByStore.set(row.store_id, months);
  }
  const liveMonthAccumulators = new Map<string, {
    storeId: string; period: string; revenue: number; returns: number; receipts: number; items: number;
    knownRevenue: number; knownReceipts: number; knownItems: number; missingRevenue: number; missingReceipts: number;
    missingItems: number; itemReceipts: number; dates: Set<string>;
  }>();
  for (const shift of yearlyShiftRows) {
    if (storeById.get(shift.store_id)?.name === "Урбан" && shift.shift_date < "2026-08-01") continue;
    if (shift.is_erroneous || !["closed", "auto_closed"].includes(shift.status)) continue;
    const period = shift.shift_date.slice(0, 7);
    const key = `${shift.store_id}:${period}`;
    const accumulator = liveMonthAccumulators.get(key) ?? {
      storeId: shift.store_id, period, revenue: 0, returns: 0, receipts: 0, items: 0,
      knownRevenue: 0, knownReceipts: 0, knownItems: 0, missingRevenue: 0, missingReceipts: 0,
      missingItems: 0, itemReceipts: 0, dates: new Set<string>(),
    };
    accumulator.dates.add(shift.shift_date);
    const report = one(shift.shift_closing_reports);
    if (!report) {
      accumulator.missingRevenue++;
      accumulator.missingReceipts++;
      accumulator.missingItems++;
      liveMonthAccumulators.set(key, accumulator);
      continue;
    }
    const gross = report.gross_revenue != null
      ? asNumber(report.gross_revenue)
      : report.cash_revenue != null && report.card_revenue != null
        ? asNumber(report.cash_revenue) + asNumber(report.card_revenue)
        : null;
    if (gross === null) accumulator.missingRevenue++;
    else { accumulator.revenue += gross; accumulator.knownRevenue++; }
    const returns = asNumber(report.cash_returns) + asNumber(report.card_returns);
    accumulator.returns += returns;
    const validReceiptCount = report.receipt_count !== null && !(report.receipt_count === 0 && gross !== null && gross - returns > 0);
    if (!validReceiptCount) accumulator.missingReceipts++;
    else { accumulator.receipts += Number(report.receipt_count); accumulator.knownReceipts++; }
    if (report.items_sold_count === null) accumulator.missingItems++;
    else {
      accumulator.items += Number(report.items_sold_count);
      accumulator.knownItems++;
      accumulator.itemReceipts += Number(report.receipt_count || 0);
    }
    liveMonthAccumulators.set(key, accumulator);
  }
  for (const [key, row] of liveMonthAccumulators) {
    const itemMonth = historyByStore.get(row.storeId) ?? new Map<string, StoreMonthlyMetric>();
    const existing = itemMonth.get(row.period);
    if (existing?.source === "cash-sheet" && row.period !== currentMonth && row.dates.size === 0) continue;
    const receipts = row.receipts;
    const itemsSold = row.knownItems > 0 ? row.items : null;
    itemMonth.set(row.period, {
      period: row.period,
      revenue: row.revenue,
      returns: row.returns,
      receipts,
      itemsSold,
      averageCheck: receipts > 0 && !row.missingRevenue && !row.missingReceipts ? (row.revenue - row.returns) / receipts : null,
      checkDepth: row.itemReceipts > 0 && !row.missingReceipts && !row.missingItems ? row.items / row.itemReceipts : null,
      salesPlan: planByStoreMonth.get(key) ?? null,
      seasonality: existing?.seasonality ?? null,
      activeDays: row.dates.size,
      missingRevenue: row.missingRevenue,
      missingReceipts: row.missingReceipts,
      missingItems: row.missingItems,
      missingItemsUnit: "см.",
      source: "app",
    });
    historyByStore.set(row.storeId, itemMonth);
  }
  for (const [storeId, months] of historyByStore) {
    for (const [monthKey, month] of months) {
      month.salesPlan = planByStoreMonth.get(`${storeId}:${monthKey}`) ?? null;
    }
  }

  const generatedPlans: Array<{
    store_id: string; period_start: string; period_end: string; sales_plan_amount: number;
    average_check_target: number | null; check_depth_target: number | null;
    is_auto_generated: boolean; updated_by: string;
  }> = [];
  const nextPlanByStore = new Map((nextPlanRowsResult.data ?? []).map((plan) => [plan.store_id, plan]));
  const generationPeriods = new Set([nextPlanPeriod, ...(period > currentMonth ? [period] : [])]);
  for (const generationPeriod of generationPeriods) {
    const generationStart = `${generationPeriod}-01`;
    const generationEnd = new Date(Date.UTC(Number(generationPeriod.slice(0, 4)), Number(generationPeriod.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const existingPlans = generationPeriod === period ? planByStore : nextPlanByStore;
    for (const store of storeDetails) {
      if (!isRetailStoreForMotivation(store.name) || existingPlans.has(store.id)) continue;
      const observations = [...(historyByStore.get(store.id)?.values() ?? [])].map((row) => ({
        period: row.period,
        revenue: row.revenue,
        returns: row.returns,
        receipts: row.receipts,
        itemsSold: row.itemsSold,
        activeDays: row.activeDays,
        missingRevenue: row.missingRevenue,
        missingReceipts: row.missingReceipts,
        missingItems: row.missingItems,
      }));
      const completedObservations = observations.filter((row) => row.period < currentMonth);
      const forecast = forecastStorePlan(store.name, generationPeriod, completedObservations);
      if (forecast.sales === null) continue;
      const generated = {
        store_id: store.id,
        period_start: generationStart,
        period_end: generationEnd,
        sales_plan_amount: forecast.sales,
        average_check_target: forecast.averageCheck,
        check_depth_target: forecast.checkDepth,
        is_auto_generated: true,
        updated_by: user.id,
      };
      generatedPlans.push(generated);
    }
  }
  let autoPlanWarning = false;
  if (generatedPlans.length) {
    try {
      const { error } = await supabase.from("store_sales_plans")
        .upsert(generatedPlans, { onConflict: "store_id,period_start,period_end", ignoreDuplicates: true });
      if (error) throw new Error(`Не удалось сохранить автоматические планы: ${error.message}`);
      // A concurrent manual insert may have won; render only rows actually stored.
      const expectedKeys = new Set(generatedPlans.map((plan) => `${plan.store_id}:${plan.period_start}:${plan.period_end}`));
      const { data: savedPlans, error: savedPlansError } = await supabase.from("store_sales_plans")
        .select("store_id, period_start, period_end, sales_plan_amount, average_check_target, check_depth_target, is_auto_generated")
        .in("store_id", [...new Set(generatedPlans.map((plan) => plan.store_id))])
        .in("period_start", [...new Set(generatedPlans.map((plan) => plan.period_start))])
        .returns<Array<PlanRow & { period_start: string; period_end: string }>>();
      if (savedPlansError) throw new Error(savedPlansError.message);
      for (const plan of savedPlans ?? []) {
        if (!expectedKeys.has(`${plan.store_id}:${plan.period_start}:${plan.period_end}`)) continue;
        const month = plan.period_start.slice(0, 7);
        const amount = asNumber(plan.sales_plan_amount);
        planByStoreMonth.set(`${plan.store_id}:${month}`, amount);
        const history = historyByStore.get(plan.store_id)?.get(month);
        if (history) history.salesPlan = amount;
        if (plan.period_start === periodStart && plan.period_end === periodEnd) planByStore.set(plan.store_id, plan);
      }
    } catch {
      // Keep the dashboard usable and leave unconfirmed plans absent.
      autoPlanWarning = true;
    }
  }

  const shiftsByStore = groupDashboardRows(relevantShiftRows, (shift) => shift.store_id);
  const closedShifts = relevantShiftRows.filter((shift) => !shift.is_erroneous && shift.status === "closed");
  const closedByStore = groupDashboardRows(closedShifts, (shift) => shift.store_id);
  const tasksByStore = groupDashboardRows(taskRows, (task) => task.store_id);
  const checklistsByStore = groupDashboardRows(checklistRows, (row) => row.store_id);
  const checklistsByEmployee = groupDashboardRows(checklistRows, (row) => row.employee_id);
  const schedulesByStore = groupDashboardRows(scheduleRows, (row) => row.store_id);
  const reportedShifts = closedShifts.flatMap((shift) => {
    const report = one(shift.shift_closing_reports);
    return report ? [{ shift, report }] : [];
  });
  const employeeParticipations = indexDashboardParticipants(
    reportedShifts,
    ({ shift }) => shift.shift_participants,
    (participant) => participant.employee_id,
    ({ shift, report }, participant) => {
      const time = one(participant.shift_work_times);
      return { shift, report, hours: time?.confirmed_at ? asNumber(time.paid_hours) : null };
    },
  );

  const taskAssignmentsByEmployee = new Map<string, TaskRow[]>();
  for (const task of taskRows) {
    if (!task.due_at || task.status === "cancelled") continue;
    const timeZone = storeById.get(task.store_id)?.timezone ?? "Asia/Vladivostok";
    const createdLocalDate = localDateAt(task.created_at, timeZone);
    const dueLocalDate = localDateAt(task.due_at, timeZone);
    if (!dueLocalDate || dueLocalDate < periodStart || dueLocalDate > periodEnd) continue;
    const creditedEmployeeIds = task.assignee_employee_id
      ? [task.assignee_employee_id]
      : [...new Set((closedByStore.get(task.store_id) ?? []).filter((shift) => createdLocalDate && shift.shift_date >= createdLocalDate && shift.shift_date <= dueLocalDate)
        .flatMap((shift) => shift.shift_participants.map((participant) => participant.employee_id)))];
    for (const employeeId of creditedEmployeeIds) {
      const assigned = taskAssignmentsByEmployee.get(employeeId) ?? [];
      assigned.push(task);
      taskAssignmentsByEmployee.set(employeeId, assigned);
    }
  }

  const storeMetrics: DashboardData["storeMetrics"] = storeDetails.map((store) => {
    const rows = shiftsByStore.get(store.id) ?? [];
    const validShifts = closedByStore.get(store.id) ?? [];
    const shiftReports = validShifts.map((shift) => one(shift.shift_closing_reports));
    const checkMetrics = summarizeDashboardChecks(shiftReports);
    const reports = shiftReports.filter((row): row is ReportRow => Boolean(row));
    const appNet = reports.reduce((sum, row) => sum + asNumber(row.net_revenue), 0);
    const appGross = reports.reduce((sum, row) => sum + asNumber(row.cash_revenue) + asNumber(row.card_revenue), 0);
    const appReturns = reports.reduce((sum, row) => sum + asNumber(row.cash_returns) + asNumber(row.card_returns), 0);
    const appReceipts = checkMetrics.receipts;
    const appItems = checkMetrics.items;
    const itemsReceipts = checkMetrics.receipts;
    const historicalMonth = historyByStore.get(store.id)?.get(period);
    const historicalDays = dailyHistoryByStore.get(store.id) ?? [];
    const hasHistoricalMonth = period !== currentMonth && historicalMonth?.source === "cash-sheet";
    const gross = hasHistoricalMonth ? historicalMonth.revenue : appGross;
    const returns = hasHistoricalMonth ? historicalMonth.returns : appReturns;
    const receipts = hasHistoricalMonth ? historicalMonth.receipts : appReceipts;
    const items = hasHistoricalMonth ? historicalMonth.itemsSold : appItems;
    const net = hasHistoricalMonth ? gross - returns : appNet;
    const comparableItemsReceipts = hasHistoricalMonth ? receipts : itemsReceipts;
    const storeTasks = tasksByStore.get(store.id) ?? [];
    const dueTasks = storeTasks.filter((task) => {
      const dueLocalDate = localDateAt(task.due_at, store.timezone ?? "Asia/Vladivostok");
      return dueLocalDate && dueLocalDate >= periodStart && dueLocalDate <= periodEnd && ["done", "overdue"].includes(task.status);
    });
    const checks = checklistsByStore.get(store.id) ?? [];
    const plan = planByStore.get(store.id) ?? null;
    const averageCheck = hasHistoricalMonth ? historicalMonth.averageCheck : checkMetrics.averageCheck;
    const checkDepth = hasHistoricalMonth ? historicalMonth.checkDepth : checkMetrics.checkDepth;
    const salesByDay = new Map<string, number>();
    for (const shift of validShifts) {
      const report = one(shift.shift_closing_reports);
      salesByDay.set(shift.shift_date, (salesByDay.get(shift.shift_date) ?? 0) + asNumber(report?.net_revenue));
    }
    const onTimeTasks = dueTasks.filter((task) => task.status === "done" && task.completed_at && task.due_at && new Date(task.completed_at) <= new Date(task.due_at)).length;
    const importedDays = hasHistoricalMonth && historicalDays.length
      ? historicalDays.map((row) => ({ date: row.sales_date, amount: asNumber(row.revenue_amount) }))
      : null;
    return {
      id: store.id, name: store.name, city: store.city,
      netRevenue: net, grossRevenue: gross, returns, receipts, itemsSold: items, itemsReceipts: comparableItemsReceipts, averageCheck,
      checkDepth,
      missingRevenue: hasHistoricalMonth ? historicalMonth.missingRevenue : checkMetrics.missingRevenue,
      missingReceipts: hasHistoricalMonth ? historicalMonth.missingReceipts : checkMetrics.missingReceipts,
      missingItems: hasHistoricalMonth ? historicalMonth.missingItems : checkMetrics.missingItems,
      shiftCount: importedDays ? historicalDays.reduce((sum, day) => sum + Number(day.nonzero_turnover_shifts || 0), 0) : validShifts.length, erroneousShiftCount: rows.filter((shift) => shift.is_erroneous).length,
      plannedShifts: (schedulesByStore.get(store.id) ?? []).filter((row) => ["planned", "planned_secondary"].includes(row.status)).length,
      salesPlan: plan ? asNumber(plan.sales_plan_amount) : null,
      planCompletion: plan && asNumber(plan.sales_plan_amount) > 0 ? net / asNumber(plan.sales_plan_amount) * 100 : null,
      averageCheckTarget: plan?.average_check_target == null ? null : asNumber(plan.average_check_target),
      checkDepthTarget: plan?.check_depth_target == null ? null : asNumber(plan.check_depth_target),
      averageCheckAchieved: plan?.average_check_target != null && averageCheck !== null && Math.round(averageCheck * 100) / 100 >= asNumber(plan.average_check_target),
      checkDepthAchieved: plan?.check_depth_target != null && checkDepth !== null && Math.round(checkDepth * 100) / 100 >= asNumber(plan.check_depth_target),
      taskOpen: storeTasks.filter((task) => ["open", "in_progress", "overdue"].includes(task.status)).length,
      taskOverdue: dueTasks.filter((task) => task.status === "overdue" || (task.status !== "done" && task.due_at! < new Date().toISOString())).length,
      taskDone: dueTasks.filter((task) => task.status === "done").length,
      taskOnTime: onTimeTasks,
      taskDueCount: dueTasks.length,
      checklistCount: checks.length,
      checklistScoreTotal: checks.reduce((sum, row) => sum + asNumber(row.average_score), 0),
      checklistAverage: checks.length ? checks.reduce((sum, row) => sum + asNumber(row.average_score), 0) / checks.length : null,
      employeeCount: new Set(validShifts.flatMap((shift) => shift.shift_participants.map((person) => person.employee_id))).size,
      cashAmount: lastCashByStore.has(store.id) ? asNumber(lastCashByStore.get(store.id)!.cash_amount) : null,
      cashUpdatedAt: lastCashByStore.get(store.id)?.created_at ?? null,
      dailySales: importedDays ?? [...salesByDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, amount]) => ({ date, amount })),
      monthlyHistory: [...(historyByStore.get(store.id)?.values() ?? [])].sort((a, b) => a.period.localeCompare(b.period)),
    };
  });

  const employeeMetrics: DashboardData["employeeMetrics"] = [...employeeMap.values()].map((employee) => {
    const participations = employeeParticipations.get(employee.id) ?? [];
    const assignedTasks = taskAssignmentsByEmployee.get(employee.id) ?? [];
    const checks = checklistsByEmployee.get(employee.id) ?? [];
    const participationsByStore = groupDashboardRows(participations, (row) => row.shift.store_id);
    const employeeTasksByStore = groupDashboardRows(assignedTasks, (task) => task.store_id);
    const employeeChecksByStore = groupDashboardRows(checks, (row) => row.store_id);
    const checkedHours = participations.reduce((sum, row) => sum + (row.hours ?? 0), 0);
    const checkMetrics = summarizeDashboardChecks(participations.map(({ report }) => report));
    const receipts = checkMetrics.receipts;
    const net = participations.reduce((sum, row) => sum + asNumber(row.report.net_revenue), 0);
    const byStore = Object.fromEntries([...employee.stores].map((storeId) => {
      const storeParticipations = participationsByStore.get(storeId) ?? [];
      const storeTasks = employeeTasksByStore.get(storeId) ?? [];
      const storeChecks = employeeChecksByStore.get(storeId) ?? [];
      const storeChecksMetrics = summarizeDashboardChecks(storeParticipations.map(({ report }) => report));
      return [storeId, {
        shiftCount: new Set(storeParticipations.map((row) => row.shift.id)).size,
        confirmedHours: storeParticipations.reduce((sum, row) => sum + (row.hours ?? 0), 0),
        netRevenue: storeParticipations.reduce((sum, row) => sum + asNumber(row.report.net_revenue), 0),
        grossRevenue: storeParticipations.reduce((sum, row) => sum + asNumber(row.report.cash_revenue) + asNumber(row.report.card_revenue), 0),
        returns: storeParticipations.reduce((sum, row) => sum + asNumber(row.report.cash_returns) + asNumber(row.report.card_returns), 0),
        receipts: storeChecksMetrics.receipts,
        itemsSold: storeChecksMetrics.items,
        itemsReceipts: storeChecksMetrics.receipts,
        averageCheck: storeChecksMetrics.averageCheck,
        checkDepth: storeChecksMetrics.checkDepth,
        taskDueCount: storeTasks.filter((task) => ["done", "overdue"].includes(task.status)).length,
        taskDone: storeTasks.filter((task) => task.status === "done").length,
        taskOnTime: storeTasks.filter((task) => task.status === "done" && task.completed_at && new Date(task.completed_at) <= new Date(task.due_at!)).length,
        checklistCount: storeChecks.length,
        checklistAverage: storeChecks.length ? storeChecks.reduce((sum, row) => sum + asNumber(row.average_score), 0) / storeChecks.length : null,
      } satisfies DashboardData["employeeMetrics"][number]["byStore"][string]];
    }));
    const payrollEntry = payrollByEmployee.get(employee.id);
    const academySnapshot = payrollEntry?.calculation_snapshot?.academy_payroll;
    const academyBreakdown = academySnapshot && typeof academySnapshot === "object" ? academySnapshot as Record<string, unknown> : null;
    return {
      id: employee.id, name: employee.name, level: levels.get(employee.id)?.level ?? null,
      storeIds: [...employee.stores],
      byStore,
      stores: [...employee.stores].map((id) => storeById.get(id)?.name ?? "").filter(Boolean),
      shiftCount: new Set(participations.map((row) => row.shift.id)).size,
      confirmedHours: checkedHours,
      participationRevenue: net,
      grossParticipationRevenue: participations.reduce((sum, row) => sum + asNumber(row.report.cash_revenue) + asNumber(row.report.card_revenue), 0),
      returns: participations.reduce((sum, row) => sum + asNumber(row.report.cash_returns) + asNumber(row.report.card_returns), 0),
      receipts,
      itemsSold: checkMetrics.items,
      averageCheck: checkMetrics.averageCheck,
      taskDueCount: assignedTasks.filter((task) => ["done", "overdue"].includes(task.status)).length, taskDone: assignedTasks.filter((task) => task.status === "done").length,
      taskOnTime: assignedTasks.filter((task) => task.status === "done" && task.completed_at && new Date(task.completed_at) <= new Date(task.due_at!)).length,
      checklistCount: checks.length,
      checklistAverage: checks.length ? checks.reduce((sum, row) => sum + asNumber(row.average_score), 0) / checks.length : null,
      payroll: payrollEntry ? asNumber(payrollEntry.total_payout_amount) : null,
      payrollParts: payrollEntry ? {
        mode: academyBreakdown ? "academy" as const : "legacy" as const,
        sales: asNumber(payrollEntry.sales_pay_amount), base: asNumber(payrollEntry.base_salary_amount),
        bonus: asNumber(payrollEntry.plan_bonus_amount) + asNumber(payrollEntry.manual_bonus_amount),
        advances: asNumber(payrollEntry.advance_amount), deductions: asNumber(payrollEntry.expiration_writeoff_amount) + asNumber(payrollEntry.inventory_loss_amount) + asNumber(payrollEntry.product_writeoff_amount) + (productAdjustmentByEmployee.get(employee.id) ?? 0),
        expiration: asNumber(payrollEntry.expiration_writeoff_amount), inventory: asNumber(payrollEntry.inventory_loss_amount),
        product: asNumber(payrollEntry.product_writeoff_amount) + (productAdjustmentByEmployee.get(employee.id) ?? 0),
        hourly: asNumber(academyBreakdown?.hourlyPay as number | string | null),
        commission: asNumber(academyBreakdown?.commission as number | string | null),
        taskBonus: asNumber(academyBreakdown?.taskBonus as number | string | null),
        checklistBonus: asNumber(academyBreakdown?.checklistBonus as number | string | null),
        commercialKpiBonus: asNumber(academyBreakdown?.commercialKpiBonus as number | string | null),
        contestBonus: asNumber(academyBreakdown?.contestBonus as number | string | null),
        networkPackage: asNumber(academyBreakdown?.networkPackage as number | string | null),
        mentorshipPackage: asNumber(academyBreakdown?.mentorshipPackage as number | string | null),
        paidHours: asNumber(academyBreakdown?.paidHours as number | string | null),
      } : null,
    };
  }).sort((a, b) => b.participationRevenue - a.participationRevenue);

  const checkedEmployeeIds = new Set(checklistRows.map((row) => row.employee_id));
  const missingChecklistByEmployee = new Map<string, { name: string; storeIds: Set<string> }>();
  for (const shift of relevantShiftRows) {
    if (shift.is_erroneous || !["opened", "closed", "auto_closed", "correction_required"].includes(shift.status)) continue;
    for (const participant of shift.shift_participants) {
      if (checkedEmployeeIds.has(participant.employee_id)) continue;
      const person = one(participant.employees);
      if (!person) continue;
      const entry = missingChecklistByEmployee.get(person.id) ?? { name: person.full_name, storeIds: new Set<string>() };
      entry.storeIds.add(shift.store_id);
      missingChecklistByEmployee.set(person.id, entry);
    }
  }
  const missingChecklistEmployees: MissingChecklistEmployee[] = [...missingChecklistByEmployee.entries()]
    .map(([id, employee]) => ({
      id,
      name: employee.name,
      storeIds: [...employee.storeIds],
      stores: [...employee.storeIds].map((storeId) => storeById.get(storeId)?.name ?? "").filter(Boolean),
    }))
    .sort((left, right) => left.name.localeCompare(right.name, "ru"));

  const dailySales = new Map<string, number>();
  for (const metric of storeMetrics) for (const day of metric.dailySales) {
    dailySales.set(day.date, (dailySales.get(day.date) ?? 0) + day.amount);
  }
  const openShifts = currentOpenQuery.count ?? 0;
  return <DashboardView
    initialPeriod={period}
    periods={periods}
    initialMainTab={mainTab}
    initialStoreTab={storeTab}
    stores={stores.map(({ id, name, city }) => ({ id, name, city }))}
    storeMetrics={storeMetrics}
    employeeMetrics={employeeMetrics}
    missingChecklistEmployees={missingChecklistEmployees}
    closedShifts={closedShiftItems}
    closedShiftParentCity={employeeScope.city ?? "Все города"}
    openShifts={openShifts}
    vaultBalance={vaultBalance}
    canDepositVault={canDepositVault}
    canWithdrawVault={canWithdrawVault}
    autoPlanWarning={autoPlanWarning}
    message={params.message}
    detail={params.detail}
  />;
}
