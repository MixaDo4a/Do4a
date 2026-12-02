import { NextRequest, NextResponse } from "next/server";
import { CHECKLIST_ROLES, getCurrentRoleCodes, hasAnyRole, RoleRelation, roleCodeFromRelation } from "@/lib/auth/roles";
import { getAccessibleStores } from "@/lib/auth/stores";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { dispatchPushNotificationsFromEvent } from "@/lib/push";

function integer(formData: FormData, key: string) {
  const raw = String(formData.get(key) ?? "").trim();
  const value = Number(raw);

  if (!Number.isInteger(value)) {
    throw new Error(`Invalid integer: ${key}`);
  }

  return value;
}

function monthStart(date = new Date()) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)).toISOString().slice(0, 10);
}

function safeFileName(name: string) {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");

  return cleaned || "checklist-photo";
}

async function uploadChecklistItemPhotos(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  formData: FormData,
  submissionId: string,
  rows: { id: string; item_id: string }[],
  userId: string,
) {
  for (const row of rows) {
    const photo = formData.get(`photo_${row.item_id}`);

    if (!(photo instanceof File) || photo.size === 0) {
      continue;
    }

    const path = `${submissionId}/${row.item_id}/${crypto.randomUUID()}-${safeFileName(photo.name)}`;
    const contentType = photo.type || "application/octet-stream";
    const { error: uploadError } = await supabase.storage.from("checklist-photos").upload(path, photo, {
      contentType,
      upsert: false,
    });

    if (uploadError) {
      throw new Error(uploadError.message);
    }

    const { data: fileRow, error: fileError } = await supabase
      .from("files")
      .insert({
        bucket: "checklist-photos",
        path,
        mime_type: contentType,
        size_bytes: photo.size,
        uploaded_by: userId,
        related_entity_type: "checklist_submission_item",
        related_entity_id: row.id,
      })
      .select("id")
      .single();

    if (fileError || !fileRow) {
      throw new Error(fileError?.message ?? "Checklist photo metadata was not saved");
    }

    const { error: linkError } = await supabase.from("checklist_submission_item_files").insert({
      submission_item_id: row.id,
      file_id: fileRow.id,
      uploaded_by: userId,
    });

    if (linkError) {
      throw new Error(linkError.message);
    }
  }
}

export async function POST(request: NextRequest) {
  const formData = await request.formData();
  const storeId = String(formData.get("store_id") ?? "").trim();
  const employeeId = String(formData.get("employee_id") ?? "").trim();
  const templateId = String(formData.get("template_id") ?? "").trim();
  const comment = String(formData.get("comment") ?? "").trim() || null;

  if (!storeId || !employeeId || !templateId) {
    return NextResponse.redirect(new URL("/checklists/new?message=required", request.url), 303);
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.redirect(new URL("/login", request.url), 303);
  }

  const { roles } = await getCurrentRoleCodes();
  if (!hasAnyRole(roles, CHECKLIST_ROLES)) {
    return NextResponse.redirect(new URL("/checklists/new?message=access-error", request.url), 303);
  }

  const { data: auditorProfile, error: auditorError } = await supabase
    .from("profiles")
    .select("employee_id")
    .eq("id", user.id)
    .single();

  if (auditorError || !auditorProfile?.employee_id) {
    return NextResponse.redirect(new URL("/checklists/new?message=access-error", request.url), 303);
  }
  if (roles.includes("store_manager") && employeeId === auditorProfile.employee_id) {
    return NextResponse.redirect(new URL("/checklists/new?message=employee-error", request.url), 303);
  }

  const accessibleStores = await getAccessibleStores(supabase);
  if (!accessibleStores.some((store) => store.id === storeId && store.status !== "archived")) {
    return NextResponse.redirect(new URL("/checklists/new?message=access-error", request.url), 303);
  }

  const { data: employee, error: employeeError } = await supabase
    .from("employees")
    .select("employee_status, full_name, is_active, employee_store_assignments(store_id, valid_from, valid_to)")
    .eq("id", employeeId)
    .single();

  const today = new Date().toISOString().slice(0, 10);
  if (employeeError || !employee?.is_active || !employee.employee_store_assignments.some((assignment) =>
    assignment.store_id === storeId && assignment.valid_from <= today && (!assignment.valid_to || assignment.valid_to >= today))) {
    return NextResponse.redirect(new URL("/checklists/new?message=employee-error", request.url), 303);
  }

  const { data: targetProfiles, error: profileError } = await supabase
    .from("profiles")
    .select("id")
    .eq("employee_id", employeeId);
  if (profileError || !targetProfiles?.length) {
    return NextResponse.redirect(new URL("/checklists/new?message=employee-error", request.url), 303);
  }
  const { data: targetRoles, error: targetRolesError } = await supabase
    .from("user_roles")
    .select("roles(code)")
    .in("profile_id", targetProfiles.map((profile) => profile.id))
    .is("revoked_at", null)
    .returns<{ roles: RoleRelation }[]>();
  if (targetRolesError || !targetRoles?.some((row) => ["manager", "store_manager"].includes(roleCodeFromRelation(row.roles) ?? ""))) {
    return NextResponse.redirect(new URL("/checklists/new?message=employee-error", request.url), 303);
  }

  const [{ data: storeRow }, { data: checkedEmployeeRow }] = await Promise.all([
    supabase.from("stores").select("name, city").eq("id", storeId).maybeSingle<{ name: string; city: string }>(),
    supabase.from("employees").select("full_name").eq("id", employeeId).maybeSingle<{ full_name: string }>(),
  ]);
  const storeLabel = storeRow ? `${storeRow.name}, ${storeRow.city}` : storeId;
  const employeeLabel = checkedEmployeeRow?.full_name ?? "Сотрудник";

  const [itemsResult, settingsResult] = await Promise.all([
    supabase
      .from("checklist_items")
      .select("id, title, store_id, checklist_item_weights(employee_status, weight_amount)")
      .eq("template_id", templateId)
      .eq("is_active", true),
    supabase
      .from("store_checklist_item_settings")
      .select("item_id, is_enabled, custom_title, custom_description, weight_padawan, weight_experienced")
      .eq("store_id", storeId)
      .returns<
        {
          item_id: string;
          is_enabled: boolean;
          custom_title: string | null;
          custom_description: string | null;
          weight_padawan: number;
          weight_experienced: number;
        }[]
      >(),
  ]);

  const { data: items, error: itemsError } = itemsResult;
  const { data: settings, error: settingsError } = settingsResult;

  if (itemsError || settingsError || !items || items.length === 0) {
    return NextResponse.redirect(new URL("/checklists/new?message=template-error", request.url), 303);
  }

  const settingsByItem = new Map(settings.map((row) => [row.item_id, row]));

  let rows: {
    item_id: string;
    title_snapshot: string;
    description_snapshot: string | null;
    score: number;
    weight_amount_snapshot: number;
    result_amount: number;
    comment: string | null;
  }[];

  try {
    rows = items
      .filter((item) => {
        if (item.store_id && item.store_id !== storeId) return false;
        const setting = settingsByItem.get(item.id);
        return setting ? setting.is_enabled : true;
      })
      .map((item) => {
        const score = integer(formData, `score_${item.id}`);

        if (score < 1 || score > 10) {
          throw new Error("Checklist score must be between 1 and 10");
        }

        const weights = item.checklist_item_weights as {
          employee_status: string;
          weight_amount: number | string;
        }[];
        const storeSetting = settingsByItem.get(item.id);
        const weight = storeSetting
          ? {
              weight_amount:
                employee.employee_status === "experienced"
                  ? storeSetting.weight_experienced
                  : storeSetting.weight_padawan,
            }
          : weights.find((row) => row.employee_status === employee.employee_status);

        if (!weight) {
          throw new Error("Checklist weight is missing");
        }

        const weightAmount = Number(weight.weight_amount);
        const resultAmount = Math.round(((weightAmount / 10) * score) * 100) / 100;

        return {
          item_id: item.id,
          title_snapshot: storeSetting?.custom_title || item.title,
          description_snapshot: storeSetting?.custom_description || null,
          score,
          weight_amount_snapshot: weightAmount,
          result_amount: resultAmount,
          comment: String(formData.get(`comment_${item.id}`) ?? "").trim() || null,
        };
      });
    if (rows.length === 0) throw new Error("No checklist items for this store");
  } catch {
    return NextResponse.redirect(new URL("/checklists/new?message=save-error", request.url), 303);
  }

  const averageScore = Math.round((rows.reduce((sum, row) => sum + row.score, 0) / rows.length) * 100) / 100;
  const salaryPerShiftAmount = Math.round(rows.reduce((sum, row) => sum + row.result_amount, 0) * 100) / 100;

  const { data: submission, error: submissionError } = await supabase
    .from("checklist_submissions")
    .insert({
      template_id: templateId,
      store_id: storeId,
      employee_id: employeeId,
      auditor_employee_id: auditorProfile.employee_id,
      period_month: monthStart(),
      employee_status_snapshot: employee.employee_status,
      average_score: averageScore,
      salary_per_shift_amount: salaryPerShiftAmount,
      comment,
    })
    .select("id")
    .single();

  if (submissionError || !submission) {
    return NextResponse.redirect(new URL("/checklists/new?message=save-error", request.url), 303);
  }

  const { data: savedRows, error: rowsError } = await supabase
    .from("checklist_submission_items")
    .insert(
      rows.map((row) => ({
        ...row,
        submission_id: submission.id,
      })),
    )
    .select("id, item_id")
    .returns<{ id: string; item_id: string }[]>();

  if (rowsError || !savedRows) {
    return NextResponse.redirect(new URL("/checklists/new?message=save-error", request.url), 303);
  }

  try {
    await uploadChecklistItemPhotos(supabase, formData, submission.id, savedRows, user.id);
  } catch {
    return NextResponse.redirect(new URL("/checklists/new?message=save-error", request.url), 303);
  }

  if (averageScore < 10) {
    const { data: defectTask } = await supabase
      .from("tasks")
      .insert({
        store_id: storeId,
        assignee_employee_id: employeeId,
        created_by: user.id,
        title: "Исправить недочёты проведённого чек листа",
        description: "Зайди, проверь и исправь недочёты выявленные на чек листе",
        status: "open",
        priority: "normal",
        due_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        source_checklist_submission_id: submission.id,
      })
      .select("id")
      .maybeSingle<{ id: string }>();

    if (defectTask) {
      await supabase.rpc("send_employee_notification", {
        p_employee_id: employeeId,
        p_event_type: "task_created",
        p_title: "Новая задача",
        p_body: `${employeeLabel} · ${storeLabel} · Исправить недочёты проведённого чек листа`,
        p_related_entity_type: "task",
        p_related_entity_id: defectTask.id,
      });
      await dispatchPushNotificationsFromEvent(supabase, {
        eventType: "task_created",
        relatedEntityType: "task",
        relatedEntityId: defectTask.id,
      }).catch(() => null);
    }
  }

  await supabase.rpc("send_employee_notification", {
    p_employee_id: employeeId,
    p_event_type: "checklist_saved",
    p_title: "Новый чек-лист",
    p_body: `${employeeLabel} · ${storeLabel} · средний балл ${averageScore.toFixed(2)}`,
    p_related_entity_type: "checklist_submission",
    p_related_entity_id: submission.id,
  });

  await supabase.rpc("send_store_employees_notification", {
    p_store_id: storeId,
    p_event_type: "checklist_saved",
    p_title: "Новый чек-лист",
    p_body: `${employeeLabel} · ${storeLabel} · новый чек-лист`,
    p_exclude_employee_id: employeeId,
    p_related_entity_type: "checklist_submission",
    p_related_entity_id: submission.id,
  });

  await supabase.rpc("send_store_managers_notification", {
    p_store_id: storeId,
    p_event_type: "checklist_saved",
    p_title: "Новый чек-лист",
    p_body: `${employeeLabel} · ${storeLabel} · средний балл ${averageScore.toFixed(2)}`,
    p_related_entity_type: "checklist_submission",
    p_related_entity_id: submission.id,
  });

  await dispatchPushNotificationsFromEvent(supabase, {
    eventType: "checklist_saved",
    relatedEntityType: "checklist_submission",
    relatedEntityId: submission.id,
  }).catch(() => null);

  await supabase
    .from("checklist_drafts")
    .delete()
    .eq("profile_id", user.id)
    .eq("template_id", templateId)
    .eq("store_id", storeId)
    .eq("employee_id", employeeId);

  return NextResponse.redirect(
    new URL(`/checklists/new?message=saved&salary=${salaryPerShiftAmount}&score=${averageScore}`, request.url),
    303,
  );
}


