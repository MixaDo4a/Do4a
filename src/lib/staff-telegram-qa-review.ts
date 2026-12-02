import { hasRussianProse, staffQaSupabase, telegramCall } from "@/lib/staff-telegram-qa";

export type StaffQaReview = {
  category: string;
  summary: string;
  basis?: string;
  next_step?: string;
  ignore?: boolean;
};

export async function saveStaffQaReview(reportId: string, review: StaffQaReview) {
  if (!hasRussianProse(review.summary) || (review.basis?.trim() && !hasRussianProse(review.basis)) ||
      (review.next_step?.trim() && !hasRussianProse(review.next_step))) {
    throw new Error("Review text must be written in Russian");
  }
  const supabase = staffQaSupabase();
  const { data: report, error: reportError } = await supabase.from("staff_telegram_qa_reports")
    .select("id,request_no,telegram_chat_id,telegram_thread_id,telegram_message_id,status")
    .eq("id", reportId).maybeSingle();
  if (reportError) throw new Error("Could not load report");
  if (!report || report.status !== "processing") throw new Error("Report is not currently claimed");

  const { data, error } = await supabase.rpc("staff_record_telegram_qa_review", {
    p_report_id: reportId,
    p_category: review.category,
    p_summary: review.summary,
    p_basis: review.basis ?? "",
    p_next_step: review.next_step ?? "",
    p_ignore: Boolean(review.ignore),
  });
  if (error) throw new Error("Could not save review");
  if (!data) throw new Error("Report is not currently claimed");

  const rejected = Boolean(review.ignore);
  const message = [
    `STAFF QA · заявка №${report.request_no}`,
    rejected ? "Итог: не опубликовано." : "Итог: исправление принято в работу; публикация ожидает согласования владельца.",
    `Причина: ${review.summary.trim()}`,
    rejected && review.next_step?.trim() ? `Дальше: ${review.next_step.trim()}` : "",
  ].filter(Boolean).join("\n\n").slice(0, 3900);

  let groupNotified = false;
  let ownerNotified: boolean | null = rejected ? false : null;

  if (rejected) {
    try {
      await telegramCall("sendMessage", {
        chat_id: report.telegram_chat_id,
        message_thread_id: report.telegram_thread_id,
        reply_to_message_id: report.telegram_message_id,
        text: message,
      });
      groupNotified = true;
    } catch { /* A notification failure must not roll back the saved review. */ }

    const approverId = Number(process.env.STAFF_QA_TELEGRAM_APPROVER_ID);
    if (Number.isSafeInteger(approverId)) {
      try {
        await telegramCall("sendMessage", { chat_id: approverId, text: message });
        ownerNotified = true;
      } catch { /* The group result remains available if the owner's DM is unavailable. */ }
    }
  }

  const { data: reviewEvent } = await supabase.from("staff_telegram_qa_report_history")
    .select("id,details").eq("report_id", reportId).eq("event_type", "review_saved")
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (reviewEvent) {
    await supabase.from("staff_telegram_qa_report_history").update({
      details: { ...(reviewEvent.details ?? {}), group_notified: groupNotified, owner_notified: ownerNotified },
    }).eq("id", reviewEvent.id);
  }

  return { ok: true, group_notified: groupNotified, owner_notified: ownerNotified };
}
