import { NextRequest, NextResponse } from "next/server";
import { staffQaSupabase, staffQaWorkerAuthorized } from "@/lib/staff-telegram-qa";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  if (!staffQaWorkerAuthorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const requestNo = Number(request.nextUrl.searchParams.get("request_no"));
  if (!Number.isSafeInteger(requestNo) || requestNo < 1) {
    return NextResponse.json({ error: "A valid request number is required" }, { status: 400 });
  }

  const supabase = staffQaSupabase();
  const { data: report, error: reportError } = await supabase.from("staff_telegram_qa_reports")
    .select("id,request_no,status,locked_at,processing_attempts,photo_storage_path")
    .eq("request_no", requestNo).maybeSingle();
  if (reportError) return NextResponse.json({ error: "Could not load QA report status" }, { status: 503 });
  if (!report) return NextResponse.json({ error: "QA report not found" }, { status: 404 });

  const { data: events, error: eventsError } = await supabase.from("staff_telegram_qa_report_history")
    .select("event_type,created_at")
    .eq("report_id", report.id)
    .in("event_type", ["acknowledged", "claimed", "claim_released", "owner_questioned", "owner_answered", "review_saved"])
    .order("created_at", { ascending: true }).limit(30);
  if (eventsError) return NextResponse.json({ error: "Could not load QA report history" }, { status: 503 });

  return NextResponse.json({
    request_no: report.request_no,
    status: report.status,
    locked_at: report.locked_at,
    processing_attempts: report.processing_attempts,
    has_photo: Boolean(report.photo_storage_path),
    acknowledged: (events ?? []).some((event) => event.event_type === "acknowledged"),
    events: (events ?? []).map(({ event_type, created_at }) => ({ event_type, created_at })),
  });
}
