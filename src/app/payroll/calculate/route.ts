import { NextRequest, NextResponse } from "next/server";
import { getCurrentRoleCodes, hasAnyRole, MANAGE_ROLES } from "@/lib/auth/roles";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/service-role";
import { applyAcademyPayrollToCalculatedRows } from "@/lib/payroll/academy-payroll-apply.server";

function payrollUrl(request: NextRequest, message: string, periodMonth?: string, detail?: string) {
  const url = new URL("/payroll", request.url);
  url.searchParams.set("message", message);

  if (periodMonth) {
    url.searchParams.set("period", periodMonth);
  }

  if (detail) {
    url.searchParams.set("detail", detail);
  }

  return url;
}

export async function POST(request: NextRequest) {
  const formData = await request.formData();
  const periodMonth = String(formData.get("period_month") ?? "").trim();
  const recalculateWorkHours = formData.get("recalculate_work_hours") === "yes";
  const recalculateStoreId = String(formData.get("recalculate_store_id") ?? "").trim();

  if (!periodMonth) {
    return NextResponse.redirect(payrollUrl(request, "period-required"), 303);
  }

  if (!/^\d{4}-\d{2}$/.test(periodMonth)) {
    return NextResponse.redirect(payrollUrl(request, "calculate-error", undefined, "Некорректный месяц."), 303);
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.redirect(new URL("/login", request.url), 303);
  }

  const { roles } = await getCurrentRoleCodes(supabase, user);

  if (!hasAnyRole(roles, MANAGE_ROLES)) {
    return NextResponse.redirect(payrollUrl(request, "calculate-error", periodMonth, "Недостаточно прав."), 303);
  }

  if (recalculateWorkHours && (!/^[0-9a-f-]{36}$/i.test(recalculateStoreId)
    || !hasAnyRole(roles, ["super_admin", "developer"]))) {
    return NextResponse.redirect(payrollUrl(request, "work-time-store-required", periodMonth), 303);
  }

  if (recalculateWorkHours) {
    const { error: workTimeError } = await supabase.rpc("recalculate_confirmed_shift_hours", {
      p_period_month: `${periodMonth}-01`,
      p_store_id: recalculateStoreId,
      p_reason: `Пересчёт подтверждённых часов за ${periodMonth} по исправленному графику магазина`,
    });
    if (workTimeError) {
      return NextResponse.redirect(payrollUrl(request, "calculate-error", periodMonth, workTimeError.message), 303);
    }
  }

  const { error } = await supabase.rpc("calculate_payroll_period", {
    p_period_month: `${periodMonth}-01`,
  });

  if (error) {
    return NextResponse.redirect(payrollUrl(request, "calculate-error", periodMonth, error.message), 303);
  }

  const serviceClient = createSupabaseServiceRoleClient();
  const { data: employees, error: employeesError } = await serviceClient
    .from("employees")
    .select("id")
    .eq("is_active", true);

  if (employeesError) {
    return NextResponse.redirect(payrollUrl(request, "calculate-error", periodMonth, employeesError.message), 303);
  }

  for (let index = 0; index < (employees ?? []).length; index += 8) {
    const results = await Promise.all((employees ?? []).slice(index, index + 8).map((employee) =>
      supabase.rpc("calculate_employee_payroll_period", {
        p_employee_id: employee.id,
        p_period_month: `${periodMonth}-01`,
      }),
    ));
    const employeeError = results.find((result) => result.error)?.error;
    if (employeeError) {
      return NextResponse.redirect(payrollUrl(request, "calculate-error", periodMonth, employeeError.message), 303);
    }
  }

  try {
    await applyAcademyPayrollToCalculatedRows(supabase, `${periodMonth}-01`);
  } catch (calculationError) {
    const detail = calculationError instanceof Error ? calculationError.message : "Не удалось применить расчёт Академии.";
    return NextResponse.redirect(payrollUrl(request, "calculate-error", periodMonth, detail), 303);
  }

  return NextResponse.redirect(payrollUrl(request, recalculateWorkHours ? "hours-recalculated" : "calculated", periodMonth), 303);
}

