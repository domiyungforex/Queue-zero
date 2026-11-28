"use client";

import { saveCourseAudience } from "@/lib/school-student/registration";
import { useToast } from "@/components/ui/toast";

export function CourseAudienceForm({ courseId, departments }: { courseId: string; departments: { id: string; name: string }[] }) {
  const toast = useToast();
  return (
    <form className="school-form" action={async (formData) => {
      const result = await saveCourseAudience({ ok: false, message: "" }, formData);
      if (result.ok) toast.success(result.message);
      else toast.error(result.message);
    }}>
      <h2>Participating departments</h2>
      <p>Choose who this course is intended for. Saving this list does not enroll students. Import or enroll the actual roster.</p>
      <input type="hidden" name="course_id" value={courseId} />
      <fieldset>{departments.map((department) => <label key={department.id} className="school-check"><input type="checkbox" name="department_id" value={department.id} />{department.name}</label>)}</fieldset>
      <label>Eligible level, if the course is limited<input name="level" maxLength={40} placeholder="Optional, e.g. 300" /></label>
      <button className="button-primary" type="submit">Save audience</button>
    </form>
  );
}
