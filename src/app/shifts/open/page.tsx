import { CirclePlay } from "lucide-react";
import { redirect } from "next/navigation";
import { BottomNav } from "@/components/bottom-nav";
import { SectionHeader } from "@/components/section-header";
import { getCurrentEmployeeId, getCurrentRoleCodes, hasAnyRole, OPEN_SHIFT_ROLES } from "@/lib/auth/roles";
import { getAccessibleStores } from "@/lib/auth/stores";
import { employeeName } from "@/lib/display";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type PageProps = {
  searchParams: Promise<{ message?: string; detail?: string }>;
};

type EmployeeRow = {
  id: string;
  full_name: string;
  primary_store_id: string | null;
};

const messages: Record<string, string> = {
  required: "Выберите магазин и основного продавца.",
  "same-seller": "Основной и второй продавец должны быть разными сотрудниками.",
  "store-busy": "В этом магазине уже есть открытая смена. Сначала закройте её.",
  "open-error": "Не удалось открыть смену.",
  opened: "Смена открыта.",
};

function todayIso() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Vladivostok",
  }).format(new Date());
}

export default async function OpenShiftPage({ searchParams }: PageProps) {
  const { message, detail } = await searchParams;
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { roles } = await getCurrentRoleCodes();
  const { employeeId: currentEmployeeId } = await getCurrentEmployeeId();

  if (!hasAnyRole(roles, OPEN_SHIFT_ROLES)) {
    redirect("/shifts");
  }

  const [accessibleStores, employeesResult] = await Promise.all([
    getAccessibleStores(supabase),
    supabase
      .from("employees")
      .select("id, full_name, primary_store_id")
      .eq("is_active", true)
      .order("full_name")
      .returns<EmployeeRow[]>(),
  ]);

  if (employeesResult.error) {
    throw new Error(employeesResult.error.message);
  }

  const activeStores = accessibleStores.filter((store) => store.status !== "archived");
  const { data: openShifts, error: openShiftsError } = activeStores.length > 0
    ? await supabase.from("shifts").select("store_id").in("store_id", activeStores.map((store) => store.id))
        .in("status", ["opened", "correction_required"]).returns<{ store_id: string }[]>()
    : { data: [] as { store_id: string }[], error: null };
  if (openShiftsError) throw new Error(openShiftsError.message);
  const busyStoreIds = new Set(openShifts.map((shift) => shift.store_id));
  const availableStores = activeStores.filter((store) => !busyStoreIds.has(store.id));

  const employees = employeesResult.data.map((employee) => ({
    ...employee,
    full_name: employeeName(employee),
  }));
  const storeIds = new Set(availableStores.map((store) => store.id));
  const filteredEmployees = employees.filter((employee) => employee.primary_store_id ? storeIds.has(employee.primary_store_id) : true);
  const shiftDate = todayIso();
  const managerOnly = roles.includes("manager") && !roles.some((role) => ["store_manager", "super_admin", "developer"].includes(role));
  const currentEmployee = employees.find((employee) => employee.id === currentEmployeeId);
  const currentEmployeeCanOpen = currentEmployee
    ? filteredEmployees.some((employee) => employee.id === currentEmployee.id)
    : false;
  const canOpen = availableStores.length > 0 && (managerOnly ? currentEmployeeCanOpen : filteredEmployees.length > 0);
  const openBlockReason = activeStores.length === 0
    ? "Для аккаунта нет доступных активных магазинов."
    : managerOnly && !currentEmployee
      ? "Для аккаунта не найдена привязка к активному сотруднику. Обратитесь к администратору."
      : managerOnly && currentEmployee?.primary_store_id && busyStoreIds.has(currentEmployee.primary_store_id)
        ? "В основном магазине сотрудника уже открыта смена. Повторно открыть её нельзя."
        : availableStores.length === 0
          ? "Во всех доступных магазинах уже открыты смены. Повторно открыть смену можно после закрытия текущей."
          : filteredEmployees.length === 0
            ? "Для доступных магазинов нет активных сотрудников."
            : "У сотрудника нет доступного магазина для открытия смены.";

  return (
    <main className="app-shell min-h-dvh bg-surface px-4 pb-24 pt-4 text-ink">
      <div className="mx-auto max-w-3xl">
        <SectionHeader icon={CirclePlay} title="Открытие смены" showBack />

        {message ? (
          <p className="mt-4 ui-panel p-3 text-sm text-muted shadow-soft">
            {messages[message] ?? message}
            {detail ? <span className="mt-1 block text-xs text-brand">{detail}</span> : null}
          </p>
        ) : null}

        <form action="/shifts/open/submit" className="mt-4 grid gap-4" method="post">
          <section className="ui-panel p-4">
            <h2 className="font-semibold">Смена</h2>
            <div className="mt-4 grid gap-3">
              <label className="grid gap-1 text-sm">
                <span className="text-muted">Магазин</span>
                  <select className="h-11 rounded-md border border-line px-3" name="store_id">
                  {availableStores.map((store) => (
                    <option key={store.id} value={store.id}>
                      {store.name}, {store.city}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                <span className="text-muted">Дата</span>
                <div className="flex h-11 items-center rounded-md border border-line px-3 text-ink/90">
                  {shiftDate}
                </div>
                <input name="shift_date" type="hidden" value={shiftDate} />
              </label>
            </div>
          </section>

          <section className="ui-panel p-4">
            <h2 className="font-semibold">Продавцы</h2>
            <div className="mt-4 grid gap-3">
              <label className="grid gap-1 text-sm">
                <span className="text-muted">Основной продавец</span>
                {managerOnly ? (
                  <>
                    <div className="flex h-11 items-center rounded-md border border-line px-3">{currentEmployee?.full_name ?? "Текущий сотрудник не найден"}</div>
                    <input name="primary_employee_id" type="hidden" value={currentEmployeeId ?? ""} />
                  </>
                ) : (
                  <select className="h-11 rounded-md border border-line px-3" name="primary_employee_id">
                    {filteredEmployees.map((employee) => (
                      <option key={employee.id} value={employee.id}>
                        {employee.full_name}
                      </option>
                    ))}
                  </select>
                )}
              </label>
              <label className="grid gap-1 text-sm">
                <span className="text-muted">Второй продавец</span>
                <select className="h-11 rounded-md border border-line px-3" name="secondary_employee_id">
                  <option value="">Без второго продавца</option>
                  {filteredEmployees.map((employee) => (
                    <option key={employee.id} value={employee.id}>
                      {employee.full_name}
                    </option>
                  ))}
                </select>
              </label>
              <p className="text-sm text-muted">
                Основной продавец получает 2% от оборота смены, второй продавец получает 1%.
              </p>
            </div>
          </section>

          {busyStoreIds.size > 0 ? (
            <p className="ui-panel p-3 text-sm text-muted">
              Уже открыты: {activeStores.filter((store) => busyStoreIds.has(store.id)).map((store) => store.name).join(", ")}.
            </p>
          ) : null}

          {!canOpen ? (
            <p className="rounded-md bg-white p-3 text-sm text-muted shadow-soft">
              {openBlockReason}
            </p>
          ) : null}

          <button
            className="h-12 rounded-md bg-brand px-4 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
            disabled={!canOpen}
          >
            Открыть смену
          </button>
        </form>
      </div>
      <BottomNav />
    </main>
  );
}



