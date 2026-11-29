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
    .select("id,request_no").eq("request_no", requestNo).maybeSingle();
  if (reportError) return NextResponse.json({ error: "Could not load QA report" }, { status: 503 });
  if (!report) return NextResponse.json({ error: "QA report not found" }, { status: 404 });

  const { data, error } = await supabase.from("staff_telegram_qa_owner_questions")
    .select("id,question,context,status,response_type,response_text,response_source,operator_followup,resolution_summary,created_at,answered_at,resolved_at")
    .eq("report_id", report.id).order("created_at", { ascending: true }).limit(20);
  if (error) return NextResponse.json({ error: "Could not load owner decision history" }, { status: 503 });
  return NextResponse.json({ request_no: report.request_no, questions: data ?? [] });
}
