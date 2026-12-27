"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { meetingTimes } from "@/features/meetings/schema";
import { weeklySeriesTimes } from "@/features/meetings/series";
import { getOrgContext } from "@/features/shell/queries";
import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { fail, formValues, invalid, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { pick } from "@/lib/validation";

import { classesPath, classPath } from "./paths";
import { CLASS_FIELD_NAMES, capacitySchema, classSchema } from "./schema";

const SAVE_FAILED = "לא הצלחנו לשמור. נסו שוב.";

/**
 * PKG-05: a new class: a meeting with a capacity, no lead or contact, owned by the user (the meetings' own default), written with
 * the user's session (meetings_insert, the capacity's key in the database).
 */
export async function createClassAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = classSchema.safeParse(pick(formData, CLASS_FIELD_NAMES));
  if (!parsed.success) return invalid(parsed.error, formData);
  const v = parsed.data;
  const { org } = await getOrgContext(orgId);
  if (v.weeks > 1) {
    // owner (964) ב: a weekly series, the capacity copied to every meeting (public.create_meeting_series, all or nothing);
    // each meeting is then changed on its own
    const { error } = await context.supabase.rpc("create_meeting_series", {
      p_org: orgId,
      p_meeting: { title: v.title, meeting_type: "in_person", meeting_type_id: v.meeting_type_id, location: v.location, capacity: v.capacity },
      p_times: weeklySeriesTimes(v.date, v.start_time, v.end_time, org.timeZone, v.weeks),
      p_participants: [],
    });
    if (error) return fail(dbErrorMessage(error, SAVE_FAILED), { values: formValues(formData) });
    revalidatePath(classesPath(orgId));
    return { ok: true, message: `נוצרו ${v.weeks} מפגשים שבועיים.` };
  }
  const times = meetingTimes(v.date, v.start_time, v.end_time, org.timeZone);
  const { data, error } = await context.supabase
    .from("meetings")
    .insert({
      organization_id: orgId,
      title: v.title,
      meeting_type: "in_person",
      meeting_type_id: v.meeting_type_id,
      location: v.location,
      capacity: v.capacity,
      ...times,
    })
    .select("id");
  if (error) return fail(dbErrorMessage(error, SAVE_FAILED), { values: formValues(formData) });
  if ((data?.length ?? 0) === 0) return fail(NOT_FOUND_OR_FORBIDDEN, { values: formValues(formData) });
  revalidatePath(classesPath(orgId));
  return { ok: true, message: "השיעור נוצר." };
}

/** PKG-05: changes a class's capacity (never below the people enrolled; the database decides). */
export async function setClassCapacityAction(orgId: string, meetingId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, meetingId);
  if (!context.ok) return context;
  const parsed = capacitySchema.safeParse(pick(formData, ["capacity"]));
  if (!parsed.success) return invalid(parsed.error, formData);
  const { data, error } = await context.supabase
    .from("meetings")
    .update({ capacity: parsed.data.capacity })
    .eq("organization_id", orgId)
    .eq("id", meetingId)
    .not("capacity", "is", null)
    .select("id");
  if (error) return fail(dbErrorMessage(error, SAVE_FAILED), { values: formValues(formData) });
  if ((data?.length ?? 0) === 0) return fail(NOT_FOUND_OR_FORBIDDEN, { values: formValues(formData) });
  revalidatePath(classPath(orgId, meetingId));
  return { ok: true, message: "הקיבולת נשמרה." };
}

/** PKG-05: enrols a contact (picked by search); the database sets "enrolled" or "waitlisted". */
export async function enrollContactAction(orgId: string, meetingId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const contactId = String(formData.get("contact_id") ?? "");
  const context = await actionContext(orgId, meetingId, ...(contactId ? [contactId] : []));
  if (!context.ok) return context;
  if (!contactId) return fail("בחרו איש קשר.", { fieldErrors: { contact_id: "בחרו איש קשר" } });
  const { data, error } = await context.supabase
    .from("class_enrollments")
    .insert({ organization_id: orgId, meeting_id: meetingId, contact_id: contactId })
    .select("status");
  if (error?.code === "23505") return fail("איש הקשר כבר רשום לשיעור הזה.");
  if (error) return fail(dbErrorMessage(error, SAVE_FAILED));
  if ((data?.length ?? 0) === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(classPath(orgId, meetingId));
  return { ok: true, message: data[0].status === "waitlisted" ? "השיעור מלא: איש הקשר נוסף לרשימת ההמתנה." : "איש הקשר נרשם לשיעור." };
}

const changeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("status"), value: z.enum(["cancelled", "enrolled"]) }),
  z.object({ kind: z.literal("attendance"), value: z.enum(["attended", "absent"]).nullable() }),
]);

/** PKG-05: cancels an enrollment, moves a waiting one up, or marks attendance (the database judges each). */
export async function changeEnrollmentAction(orgId: string, meetingId: string, enrollmentId: string, change: z.infer<typeof changeSchema>): Promise<ActionResult> {
  const context = await actionContext(orgId, meetingId, enrollmentId);
  if (!context.ok) return context;
  if (!validArg(changeSchema, change)) return fail(INVALID_ARGS);
  const patch = change.kind === "status" ? { status: change.value } : { attendance: change.value };
  const { data, error } = await context.supabase
    .from("class_enrollments")
    .update(patch)
    .eq("organization_id", orgId)
    .eq("meeting_id", meetingId)
    .eq("id", enrollmentId)
    .select("id");
  if (error) return fail(dbErrorMessage(error, SAVE_FAILED));
  if ((data?.length ?? 0) === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(classPath(orgId, meetingId));
  return ok();
}
