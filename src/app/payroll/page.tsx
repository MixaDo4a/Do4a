import { WalletCards } from "lucide-react";
import { redirect } from "next/navigation";
import Link from "next/link";
import { BottomNav } from "@/components/bottom-nav";
import { Metric } from "@/components/metric";
import { PayrollFilters, type PayrollFilterEmployee } from "@/components/payroll-filters";
import { PayrollMonthForm } from "@/components/payroll-month-form";
import { SectionHeader } from "@/components/section-header";
import { getCurrentEmployeeId, getCurrentRoleCodes, hasAnyRole, MANAGE_ROLES } from "@/lib/auth/roles";
import { getAccessibleStores } from "@/lib/auth/stores";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type PageProps = {
  searchParams: Promise<{ message?: string; period?: string; detail?: string; employeeId?: string; city?: string; storeId?: string; filterEmployeeId?: string }>;
};

type PayrollEntry = {
  id: string;
  employee_id: string;
  shift_count: number;
  gross_revenue: number;
  sales_pay_amount: number;
  plan_bonus_amount: number;
  checklist_salary_per_shift: number;
  base_salary_amount: number;
  manual_bonus_amount: number;
  advance_amount: number;
  expiration_writeoff_amount: number;
  inventory_loss_amount: number;
  product_writeoff_amount: number;
  carryover_debt_amount: number;
  total_payout_amount: number;
  calculation_snapshot: Record<string, unknown> | null;
  employees: { full_name: string; is_active: boolean } | null;
};

type AcademyPayrollBreakdown = {
  level: number;
  paidHours: number;
  hourlyPay: number;
  commission: number;
  taskBonus: number;
  checklistBonus: number;
  commercialKpiBonus: number;
  contestBonus: number;
  networkPackage: number;
  mentorshipPackage: number;
  commissionByShift: Record<string, number>;
};

function academyBreakdown(snapshot: Record<string, unknown> | null): AcademyPayrollBreakdown | null {
  const value = snapshot?.academy_payroll;
  if (!value || typeof value !== "object") return null;
  return value as AcademyPayrollBreakdown;
}

function legacyPlanBonus(snapshot: Record<string, unknown> | null): number | null {
  const value = snapshot?.legacy_city_payroll;
  if (!value || typeof value !== "object") return null;
  const amount = (value as { planBonus?: unknown }).planBonus;
  return typeof amount === "number" ? amount : null;
}

type PayrollAdjustment = {
  id: string;
  employee_id: string;
  adjustment_type: string;
  amount: number | string;
  reason: string;
  created_at: string;
};

type StoreAssignment = {
  employee_id: string;
  store_id: string;
  valid_from: string;
  valid_to: string | null;
};

type EmployeeStoreActivity = { employee_id: string; store_id: string };

type SalesDetail = {
  shift_id: string;
  gross_revenue: number | string;
  sales_percent: number | string;
  sales_pay_amount: number | string;
  shifts: { shift_date: string; stores: { name: string } | null } | null;
};

type ChecklistDetail = {
  id: string;
  submitted_at: string;
  salary_per_shift_amount: number | string;
  average_score: number | string;
  stores: { name: string } | null;
};

type AdjustmentTotals = {
  bonus: number;
  fine: number;
  advance: number;
  inventory: number;
  expiration: number;
  product: number;
};

const messages: Record<string, string> = {
  "period-required": "Укажите месяц.",
  "calculate-error": "Не удалось пересчитать зарплату.",
  calculated: "Зарплата пересчитана.",
  "hours-recalculated": "Часы по исправленному графику и зарплата пересчитаны.",
  "work-time-store-required": "Для пересчёта часов выберите магазин.",
};

const adjustmentLabels: Record<string, string> = {
  bonus: "Премия",
  fine: "Штраф",
  advance: "Аванс",
  inventory: "Инвентаризация",
  expiration: "Просрочка",
  product: "Товары «Под зарплату»",
};

function currentMonth() {
  return new Date().toISOString().slice(0, 7);
}

function monthStart(month: string) {
  return `${month}-01`;
}

function money(value: number | string) {
  return `${new Intl.NumberFormat("ru-RU", {
    maximumFractionDigits: 0,
  }).format(Number(value))} руб.`;
}

function emptyAdjustmentTotals(): AdjustmentTotals {
  return {
    bonus: 0,
    fine: 0,
    advance: 0,
    inventory: 0,
    expiration: 0,
    product: 0,
  };
}

export default async function PayrollPage({ searchParams }: PageProps) {
  const { message, period, detail, employeeId: requestedEmployeeId, city: requestedCity, storeId: requestedStoreId, filterEmployeeId: requestedFilterEmployeeId } = await searchParams;
  const month = period && /^\d{4}-(0[1-9]|1[0-2])$/.test(period) ? period : currentMonth();
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { roles } = await getCurrentRoleCodes();
  const { employeeId } = await getCurrentEmployeeId();
  const managerOnly = roles.includes("manager") && !hasAnyRole(roles, ["store_manager", "super_admin", "developer"]);
  const canRecalculate = hasAnyRole(roles, MANAGE_ROLES);

  const { data: payrollPeriod } = await supabase
    .from("payroll_periods")
    .select("id, period_month")
    .eq("period_month", monthStart(month))
    .maybeSingle();

  let entriesQuery = payrollPeriod?.id
    ? supabase
        .from("payroll_entries")
        .select(
          "id, employee_id, shift_count, gross_revenue, sales_pay_amount, plan_bonus_amount, checklist_salary_per_shift, base_salary_amount, manual_bonus_amount, advance_amount, expiration_writeoff_amount, inventory_loss_amount, product_writeoff_amount, carryover_debt_amount, total_payout_amount, calculation_snapshot, employees(full_name, is_active)",
        )
        .eq("payroll_period_id", payrollPeriod.id)
    : null;

  if (entriesQuery && managerOnly) {
    entriesQuery = employeeId ? entriesQuery.eq("employee_id", employeeId) : null;
  }

  const { data: entries, error } = entriesQuery
    ? await entriesQuery.order("total_payout_amount", { ascending: false }).returns<PayrollEntry[]>()
    : { data: [] as PayrollEntry[], error: null };

  if (error) {
    throw new Error(error.message);
  }

  const accessibleStores = managerOnly
    ? []
    : roles.includes("warehouse_manager")
      ? await (async () => {
          const { data, error } = await supabase.rpc("list_warehouse_payroll_stores");
          if (error) throw new Error(error.message);
          return (data ?? []) as Awaited<ReturnType<typeof getAccessibleStores>>;
        })()
      : await getAccessibleStores(supabase);
  const storeById = new Map(accessibleStores.map((store) => [store.id, store]));
  const employeeIds = entries.map((entry) => entry.employee_id);
  const assignmentsQuery = roles.includes("warehouse_manager")
    ? supabase.rpc("list_warehouse_payroll_employee_stores", { p_period_month: monthStart(month) }).returns<StoreAssignment[]>()
    : supabase
        .from("employee_store_assignments")
        .select("employee_id, store_id, valid_from, valid_to")
        .in("employee_id", employeeIds)
        .returns<StoreAssignment[]>();
  const [{ data: assignments, error: assignmentsError }, { data: salesStores, error: salesStoresError }, { data: checklistStores, error: checklistStoresError }] = employeeIds.length > 0 && !managerOnly
    ? await Promise.all([
        assignmentsQuery,
        supabase.from("sales_metrics").select("employee_id, store_id").eq("period_month", monthStart(month)).in("employee_id", employeeIds).returns<EmployeeStoreActivity[]>(),
        supabase.from("checklist_submissions").select("employee_id, store_id").eq("period_month", monthStart(month)).in("employee_id", employeeIds).returns<EmployeeStoreActivity[]>(),
      ])
    : [
        { data: [] as StoreAssignment[], error: null },
        { data: [] as EmployeeStoreActivity[], error: null },
        { data: [] as EmployeeStoreActivity[], error: null },
      ];
  if (assignmentsError) throw new Error(assignmentsError.message);
  if (salesStoresError) throw new Error(salesStoresError.message);
  if (checklistStoresError) throw new Error(checklistStoresError.message);

  const assignmentRows = Array.isArray(assignments) ? assignments as StoreAssignment[] : [];
  const periodStart = monthStart(month);
  const periodEnd = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const storeIdsByEmployee = new Map<string, Set<string>>();
  for (const assignment of assignmentRows) {
    if (!storeById.has(assignment.store_id) || assignment.valid_from > periodEnd || (assignment.valid_to && assignment.valid_to < periodStart)) continue;
    const storeIds = storeIdsByEmployee.get(assignment.employee_id) ?? new Set<string>();
    storeIds.add(assignment.store_id);
    storeIdsByEmployee.set(assignment.employee_id, storeIds);
  }
  for (const activity of [...salesStores, ...checklistStores]) {
    if (!storeById.has(activity.store_id)) continue;
    const storeIds = storeIdsByEmployee.get(activity.employee_id) ?? new Set<string>();
    storeIds.add(activity.store_id);
    storeIdsByEmployee.set(activity.employee_id, storeIds);
  }

  const filterEmployees: PayrollFilterEmployee[] = entries.map((entry) => ({
    id: entry.employee_id,
    name: entry.employees?.full_name ?? "Сотрудник",
    storeIds: [...(storeIdsByEmployee.get(entry.employee_id) ?? [])],
  })).sort((a, b) => a.name.localeCompare(b.name, "ru"));
  const selectedCity = accessibleStores.some((store) => store.city === requestedCity) ? requestedCity! : "";
  const requestedStore = storeById.get(requestedStoreId ?? "");
  const selectedStoreId = requestedStore && (!selectedCity || requestedStore.city === selectedCity) ? requestedStore.id : "";
  const matchesLocation = (entry: PayrollEntry) => {
    const assignedStoreIds = storeIdsByEmployee.get(entry.employee_id);
    if (selectedStoreId) return assignedStoreIds?.has(selectedStoreId) ?? false;
    if (selectedCity) return [...(assignedStoreIds ?? [])].some((id) => storeById.get(id)?.city === selectedCity);
    return true;
  };
  const selectedFilterEmployeeId = entries.some((entry) => entry.employee_id === requestedFilterEmployeeId && matchesLocation(entry))
    ? requestedFilterEmployeeId ?? ""
    : "";
  const visibleEntries = entries.filter((entry) => matchesLocation(entry) && (!selectedFilterEmployeeId || entry.employee_id === selectedFilterEmployeeId));
  const visibleEmployeeIds = visibleEntries.map((entry) => entry.employee_id);
  const { data: adjustments, error: adjustmentsError } = visibleEmployeeIds.length > 0
    ? await supabase
        .from("payroll_adjustments")
        .select("id, employee_id, adjustment_type, amount, reason, created_at")
        .eq("period_month", monthStart(month))
        .in("employee_id", visibleEmployeeIds)
        .returns<PayrollAdjustment[]>()
    : { data: [] as PayrollAdjustment[], error: null };

  if (adjustmentsError) {
    throw new Error(adjustmentsError.message);
  }

  const selectedEmployeeId = requestedEmployeeId && visibleEmployeeIds.includes(requestedEmployeeId) ? requestedEmployeeId : null;
  const selectedEntry = selectedEmployeeId ? visibleEntries.find((entry) => entry.employee_id === selectedEmployeeId) ?? null : null;
  const [{ data: salesDetails }, { data: checklistDetails }] = selectedEmployeeId
    ? await Promise.all([
        supabase
          .from("sales_metrics")
          .select("shift_id, gross_revenue, sales_percent, sales_pay_amount, shifts(shift_date, stores(name))")
          .eq("employee_id", selectedEmployeeId)
          .eq("period_month", monthStart(month))
          .order("created_at", { ascending: true })
          .returns<SalesDetail[]>(),
        supabase
          .from("checklist_submissions")
          .select("id, submitted_at, salary_per_shift_amount, average_score, stores(name)")
          .eq("employee_id", selectedEmployeeId)
          .eq("period_month", monthStart(month))
          .order("submitted_at", { ascending: true })
          .returns<ChecklistDetail[]>(),
      ])
    : [{ data: [] as SalesDetail[] }, { data: [] as ChecklistDetail[] }];

  const adjustmentTotalsByEmployee = new Map<string, AdjustmentTotals>();
  adjustments.forEach((adjustment) => {
    const totals = adjustmentTotalsByEmployee.get(adjustment.employee_id) ?? emptyAdjustmentTotals();
    if (adjustment.adjustment_type in totals) {
      totals[adjustment.adjustment_type as keyof AdjustmentTotals] += Number(adjustment.amount);
    }
    adjustmentTotalsByEmployee.set(adjustment.employee_id, totals);
  });

  const total = visibleEntries.reduce((sum, row) => sum + Number(row.total_payout_amount), 0);
  const sales = visibleEntries.reduce((sum, row) => sum + Number(row.sales_pay_amount), 0);
  const manualDeductions = Array.from(adjustmentTotalsByEmployee.values()).reduce(
    (sum, row) => sum + row.fine + row.advance + row.inventory + row.expiration + row.product,
    0,
  );
  const deductions = visibleEntries.reduce(
    (sum, row) =>
      sum +
      Number(row.advance_amount) +
      Number(row.expiration_writeoff_amount) +
      Number(row.inventory_loss_amount) +
      Number(row.product_writeoff_amount),
    0,
  ) + manualDeductions;

  return (
    <main className="app-shell min-h-dvh bg-surface px-4 pb-24 pt-4 text-ink">
      <div className="mx-auto max-w-5xl">
        <SectionHeader icon={WalletCards} title="Зарплата" showBack />

        {message ? (
          <p className="mt-4 ui-panel p-3 text-sm text-muted">
            {messages[message] ?? message}
            {detail ? <span className="mt-1 block text-xs text-brand">{detail}</span> : null}
          </p>
        ) : null}

        <PayrollMonthForm
          canRecalculate={canRecalculate}
          canRecalculateWorkHours={hasAnyRole(roles, ["super_admin", "developer"])}
          filters={{ city: selectedCity, storeId: selectedStoreId, employeeId: selectedFilterEmployeeId }}
          month={month}
          stores={accessibleStores.map(({ id, name }) => ({ id, name }))}
        />
        {hasAnyRole(roles, ["super_admin", "developer"]) ? (
          <Link className="mt-3 inline-flex h-10 items-center rounded-md border border-brand/40 px-3 text-sm font-semibold text-brand" href={`/payroll/academy-preview?period=${month}`}>
            Предварительный расчёт Академии
          </Link>
        ) : null}

        {!managerOnly ? (
          <PayrollFilters
            employees={filterEmployees}
            initialCity={selectedCity}
            initialEmployeeId={selectedFilterEmployeeId}
            initialStoreId={selectedStoreId}
            key={`${month}-${selectedCity}-${selectedStoreId}-${selectedFilterEmployeeId}`}
            month={month}
            stores={accessibleStores}
          />
        ) : null}
        {selectedCity || selectedStoreId ? <p className="mt-2 text-xs text-muted">Суммы показаны за весь месяц сотрудника, включая смены в других магазинах.</p> : null}

        <section className="mt-4 grid gap-3 sm:grid-cols-3">
          <Metric icon={WalletCards} label="К выплате" value={money(total)} />
          <Metric icon={WalletCards} label="Продажи" value={money(sales)} />
          <Metric icon={WalletCards} label="Удержания" value={money(deductions)} />
        </section>

        <section className="mt-6 grid gap-3">
          {visibleEntries.length === 0 ? (
            <div className="ui-panel p-4 text-sm text-muted shadow-soft">
              {entries.length === 0 ? "За выбранный месяц зарплата еще не рассчитана." : "По выбранным фильтрам начислений нет."}
            </div>
          ) : (
            visibleEntries.map((entry) => {
              const adjustmentTotals = adjustmentTotalsByEmployee.get(entry.employee_id) ?? emptyAdjustmentTotals();
              const displayedPayout = Number(entry.total_payout_amount) - adjustmentTotals.advance;
              const academy = academyBreakdown(entry.calculation_snapshot);
              const usesAcademy = Boolean(academy) || entry.calculation_snapshot?.calculation_mode === "academy";

              return (
              <Link
                key={entry.id}
                className="ui-panel block p-4 transition hover:border-brand/60"
                href={`/payroll/statement?period=${month}&employeeId=${entry.employee_id}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="font-semibold">{entry.employees?.full_name ?? "Сотрудник"}</h2>
                    <p className="mt-1 text-sm text-muted">
                      Смен: {entry.shift_count} · Оборот: {money(entry.gross_revenue)}
                    </p>
                  </div>
                  <strong>{money(displayedPayout)}</strong>
                </div>

                <div className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
                  <span>Продажи: {money(entry.sales_pay_amount)}</span>
                  <span>План и премии: {money(entry.plan_bonus_amount)}</span>
                  {!usesAcademy ? <span>Оклад за смену: {money(entry.checklist_salary_per_shift)}</span> : null}
                  <span>Оклад: {money(entry.base_salary_amount)}</span>
                  {academy ? <span className="sm:col-span-2 text-muted">Академия LVL{academy.level}: {academy.paidHours.toLocaleString("ru-RU")} ч · часовая часть {money(academy.hourlyPay)} · комиссия {money(academy.commission)} · задачи {money(academy.taskBonus)} · чек-лист {money(academy.checklistBonus)} · KPI {money(academy.commercialKpiBonus)} · конкурс {money(academy.contestBonus)} · наставничество {money(academy.mentorshipPackage)} · работа сети {money(academy.networkPackage)}</span> : null}
                  <span>Премии: +{money(adjustmentTotals.bonus)}</span>
                  <span>Штрафы: -{money(adjustmentTotals.fine)}</span>
                  <span>Авансы: -{money(adjustmentTotals.advance)}</span>
                  <span>Корректировки инвенты: -{money(adjustmentTotals.inventory)}</span>
                  <span>Корректировки просрока: -{money(adjustmentTotals.expiration)}</span>
                  <span>Товары «Под зарплату»: -{money(adjustmentTotals.product)}</span>
                  <span>Ручные корректировки всего (учтены в расчёте): {money(entry.manual_bonus_amount)}</span>
                  <span>Авансы: -{money(entry.advance_amount)}</span>
                  <span>Просрок: -{money(entry.expiration_writeoff_amount)}</span>
                  <span>Инвента: -{money(entry.inventory_loss_amount)}</span>
                  <span>Отдельные списания товара: -{money(entry.product_writeoff_amount)}</span>
                  {entry.carryover_debt_amount > 0 ? <span>Долг с прошлого месяца: -{money(entry.carryover_debt_amount)}</span> : null}
                </div>
              </Link>
              );
            })
          )}
        </section>

        {selectedEntry ? (
          <section id="payroll-statement" className="mt-6 ui-panel p-4 shadow-soft scroll-mt-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-sm text-muted">Зарплатная ведомость · {month}</p>
                <h2 className="mt-1 text-xl font-semibold">{selectedEntry.employees?.full_name ?? "Сотрудник"}</h2>
              </div>
              <Link className="rounded-md border border-line px-3 py-2 text-sm font-semibold" href={`/payroll?period=${month}`}>К списку</Link>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              <Metric icon={WalletCards} label="К выплате" value={money(Number(selectedEntry.total_payout_amount) - (adjustmentTotalsByEmployee.get(selectedEntry.employee_id)?.advance ?? 0))} />
              <Metric icon={WalletCards} label="Оборот" value={money(selectedEntry.gross_revenue)} />
              <Metric icon={WalletCards} label="Смены" value={String(selectedEntry.shift_count)} />
            </div>

            <div className="mt-6 grid gap-4">
              {academyBreakdown(selectedEntry.calculation_snapshot) ? (() => {
                const academy = academyBreakdown(selectedEntry.calculation_snapshot)!;
                const legacyPlan = legacyPlanBonus(selectedEntry.calculation_snapshot);
                return <div>
                  <h3 className="font-semibold">Расчёт по системе Академии</h3>
                  <div className="mt-2 grid gap-2 text-sm">
                    <p className="flex justify-between border-b border-line pb-2"><span>Уровень и подтверждённое время</span><span>LVL{academy.level} · {academy.paidHours.toLocaleString("ru-RU")} ч</span></p>
                    <p className="flex justify-between border-b border-line pb-2"><span>Почасовая часть</span><span>+{money(academy.hourlyPay)}</span></p>
                    <p className="flex justify-between border-b border-line pb-2"><span>Комиссия</span><span>+{money(academy.commission)}</span></p>
                    <p className="flex justify-between border-b border-line pb-2"><span>Премия за задачи</span><span>+{money(academy.taskBonus)}</span></p>
                    <p className="flex justify-between border-b border-line pb-2"><span>Премия за чек-лист</span><span>+{money(academy.checklistBonus)}</span></p>
                    <p className="flex justify-between border-b border-line pb-2"><span>Коммерческие KPI</span><span>+{money(academy.commercialKpiBonus)}</span></p>
                    <p className="flex justify-between border-b border-line pb-2"><span>Конкурс</span><span>+{money(academy.contestBonus)}</span></p>
                    <p className="flex justify-between border-b border-line pb-2"><span>Наставничество</span><span>+{money(academy.mentorshipPackage)}</span></p>
                    <p className="flex justify-between border-b border-line pb-2"><span>Работа сети</span><span>+{money(academy.networkPackage)}</span></p>
                    {legacyPlan !== null ? <p className="flex justify-between border-b border-line pb-2"><span>План по старой системе</span><span>+{money(legacyPlan)}</span></p> : null}
                  </div>
                </div>;
              })() : null}
              <div>
                <h3 className="font-semibold">Начисления по сменам</h3>
                <div className="mt-2 grid gap-2">
                  {(salesDetails ?? []).length === 0 ? <p className="text-sm text-muted">Данных по продажам за период нет.</p> : (salesDetails ?? []).map((row) => (
                    <div key={row.shift_id} className="rounded-md border border-line p-3 text-sm">
                      <div className="flex flex-wrap justify-between gap-2 font-semibold">
                        <span>{row.shifts?.shift_date ?? "Дата не указана"} · {row.shifts?.stores?.name ?? "Магазин"}</span>
                        <span>+{money(academyBreakdown(selectedEntry.calculation_snapshot)?.commissionByShift[row.shift_id] ?? row.sales_pay_amount)}</span>
                      </div>
                      <p className="mt-1 text-muted">Продажи: {money(row.gross_revenue)} · {academyBreakdown(selectedEntry.calculation_snapshot)?.commissionByShift[row.shift_id] !== undefined ? "Комиссия Академии" : `Процент: ${Number(row.sales_percent).toLocaleString("ru-RU")} %`}</p>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <h3 className="font-semibold">Оклад и план</h3>
                <div className="mt-2 grid gap-2 text-sm">
                  <p className="flex justify-between border-b border-line pb-2"><span>Оклад за смены</span><span className="font-semibold">+{money(selectedEntry.base_salary_amount)}</span></p>
                  {!academyBreakdown(selectedEntry.calculation_snapshot) && selectedEntry.calculation_snapshot?.calculation_mode !== "academy" ? <p className="flex justify-between border-b border-line pb-2"><span>Ставка за смену</span><span>{money(selectedEntry.checklist_salary_per_shift)}</span></p> : null}
                  <p className="flex justify-between border-b border-line pb-2"><span>Бонус за выполнение плана</span><span className="font-semibold">+{money(selectedEntry.plan_bonus_amount)}</span></p>
                </div>
                {!academyBreakdown(selectedEntry.calculation_snapshot) && selectedEntry.calculation_snapshot?.calculation_mode !== "academy" && (checklistDetails ?? []).length > 0 ? <div className="mt-2 grid gap-2 text-sm">{(checklistDetails ?? []).map((row) => <p key={row.id} className="flex justify-between border-b border-line pb-2"><span>{row.submitted_at.slice(0, 10)} · {row.stores?.name ?? "Магазин"} · чек-лист {Number(row.average_score).toFixed(2)}</span><span>Ставка {money(row.salary_per_shift_amount)}</span></p>)}</div> : null}
              </div>

              <div>
                <h3 className="font-semibold">Премии и вычеты</h3>
                <div className="mt-2 grid gap-2 text-sm">
                  {adjustments.filter((row) => row.employee_id === selectedEmployeeId).map((row) => {
                    const isBonus = row.adjustment_type === "bonus";
                    return <div key={row.id} className="flex flex-wrap justify-between gap-2 rounded-md border border-line p-3"><span>{row.created_at.slice(0, 10)} · {adjustmentLabels[row.adjustment_type] ?? row.adjustment_type}<br /><span className="text-muted">{row.reason}</span></span><span className={isBonus ? "font-semibold text-emerald-600" : "font-semibold text-brand"}>{isBonus ? "+" : "-"}{money(row.amount)}</span></div>;
                  })}
                  <p className="flex justify-between border-b border-line pb-2"><span>Авансы по закрытию смен</span><span>-{money(selectedEntry.advance_amount)}</span></p>
                  <p className="flex justify-between border-b border-line pb-2"><span>Просрочка</span><span>-{money(selectedEntry.expiration_writeoff_amount)}</span></p>
                  <p className="flex justify-between border-b border-line pb-2"><span>Инвентарные потери</span><span>-{money(selectedEntry.inventory_loss_amount)}</span></p>
                  <p className="flex justify-between border-b border-line pb-2"><span>Отдельные списания товара</span><span>-{money(selectedEntry.product_writeoff_amount)}</span></p>
                  {selectedEntry.carryover_debt_amount > 0 ? <p className="flex justify-between border-b border-line pb-2"><span>Долг с прошлого месяца</span><span>-{money(selectedEntry.carryover_debt_amount)}</span></p> : null}
                </div>
              </div>
            </div>
          </section>
        ) : null}
      </div>
      <BottomNav />
    </main>
  );
}



