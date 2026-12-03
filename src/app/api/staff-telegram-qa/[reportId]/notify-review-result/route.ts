import { NextResponse } from "next/server";
import { staffQaSupabase, staffQaWorkerAuthorized, telegramCall } from "@/lib/staff-telegram-qa";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ reportId: string }> }) {
  if (!staffQaWorkerAuthorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { reportId } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(reportId)) return NextResponse.json({ error: "Invalid report id" }, { status: 400 });

  const supabase = staffQaSupabase();
  const { data: report, error: reportError } = await supabase.from("staff_telegram_qa_reports")
    .select("id,request_no,telegram_chat_id,telegram_thread_id,status,review_summary,review_next_step")
    .eq("id", reportId).maybeSingle();
  if (reportError || !report) return NextResponse.json({ error: "Report not found" }, { status: 404 });
  if (report.status !== "reviewed" || !report.review_summary?.trim()) {
    return NextResponse.json({ error: "Report has no saved review result" }, { status: 409 });
  }

  const { data: event, error: eventError } = await supabase.from("staff_telegram_qa_report_history")
    .select("id,details").eq("report_id", reportId).eq("event_type", "review_saved")
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (eventError || !event) return NextResponse.json({ error: "Review audit event not found" }, { status: 409 });

  const details = (event.details ?? {}) as Record<string, unknown>;
  if (typeof details.review_result_group_message_id === "number") {
    return NextResponse.json({ ok: true, already_notified: true, group_notified: true });
  }

  const text = [
    `STAFF QA · заявка №${report.request_no}`,
    "Итог: проверка завершена; Production не опубликован.",
    `Результат: ${report.review_summary.trim()}`,
    report.review_next_step?.trim() ? `Дальше: ${report.review_next_step.trim()}` : "",
  ].filter(Boolean).join("\n\n").slice(0, 3900);

  try {
    const sent = await telegramCall<{ message_id: number }>("sendMessage", {
      chat_id: report.telegram_chat_id,
      ...(report.telegram_thread_id ? { message_thread_id: report.telegram_thread_id } : {}),
      text,
    });
    const { error: updateError } = await supabase.from("staff_telegram_qa_report_history").update({
      details: { ...details, review_result_group_message_id: sent.message_id, review_result_group_notified: true },
    }).eq("id", event.id);
    if (updateError) throw new Error("Could not record review notification");
    return NextResponse.json({ ok: true, already_notified: false, group_notified: true });
  } catch {
    return NextResponse.json({ error: "Could not notify the report group" }, { status: 503 });
  }
}
