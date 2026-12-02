import { Calculator } from "lucide-react";

type PayrollMonthFormProps = {
  month: string;
  canRecalculate: boolean;
  canRecalculateWorkHours?: boolean;
  stores?: { id: string; name: string }[];
  filters?: { city: string; storeId: string; employeeId: string };
};

export function PayrollMonthForm({ month, canRecalculate, canRecalculateWorkHours = false, stores = [], filters }: PayrollMonthFormProps) {
  return (
    <div className="mt-4 grid gap-3 rounded-md border border-line bg-white p-4 shadow-soft sm:grid-cols-[1fr_auto]">
      <form action="/payroll" className="grid gap-3 sm:grid-cols-[1fr_auto]" method="get">
        {filters?.city ? <input name="city" type="hidden" value={filters.city} /> : null}
        {filters?.storeId ? <input name="storeId" type="hidden" value={filters.storeId} /> : null}
        {filters?.employeeId ? <input name="filterEmployeeId" type="hidden" value={filters.employeeId} /> : null}
        <label className="grid gap-1 text-sm">
          <span className="text-muted">Месяц начислений</span>
          <input className="h-11 rounded-md border border-line px-3 outline-none focus:border-brand" defaultValue={month} name="period" required type="month" />
        </label>
        <button className="h-11 self-end rounded-md border border-line px-4 font-semibold">Показать</button>
      </form>
      {canRecalculate ? (
        <form action="/payroll/calculate" className="grid gap-2 self-end" method="post">
          <input name="period_month" type="hidden" value={month} />
          {canRecalculateWorkHours ? <div className="grid gap-2 rounded-md border border-line p-3 sm:grid-cols-[auto_minmax(180px,1fr)] sm:items-center">
            <label className="flex items-start gap-2 text-xs text-muted">
              <input className="mt-0.5 h-4 w-4" name="recalculate_work_hours" type="checkbox" value="yes" />
              <span>Пересчитать подтверждённые часы по текущему графику</span>
            </label>
            <select className="h-9 rounded-md border border-line px-2 text-xs" defaultValue="" name="recalculate_store_id">
              <option value="">Выберите магазин</option>
              {stores.map((store) => <option key={store.id} value={store.id}>{store.name}</option>)}
            </select>
          </div> : null}
          <button className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-md bg-brand px-4 font-semibold text-white">
            <Calculator size={18} /> Пересчитать зарплату
          </button>
        </form>
      ) : null}
    </div>
  );
}

