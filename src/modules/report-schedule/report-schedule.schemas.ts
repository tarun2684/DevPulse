/**
 * Zod schemas for the report-schedule module (PRD §1.9).
 *
 * Covers:
 *   - Report schedule settings (PATCH body + GET response)
 *   - Holiday calendar (create + list + response)
 *   - Leave entries (create + list + response)
 *
 * All date fields use ISO 8601 YYYY-MM-DD format.  The application must
 * interpret dates in the workspace's IANA timezone using the schedule utility
 * (Rules §12.9 — never hardcode UTC offsets).
 *
 * No consent guard — these are administrative/configuration endpoints.
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Shared date validator
// ---------------------------------------------------------------------------

const IsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be a YYYY-MM-DD date string.')
  .refine(v => !isNaN(Date.parse(v)), { message: 'Must be a valid calendar date.' });

// ---------------------------------------------------------------------------
// Report schedule settings
// ---------------------------------------------------------------------------

/**
 * PATCH /workspaces/:wsId/report-schedule body.
 * All fields optional (PATCH semantics).
 *
 * @example update delivery time only
 * { "daily_report_time": "08:30" }
 *
 * @example full update
 * {
 *   "daily_report_time": "09:00",
 *   "report_channels": ["email", "in_app"],
 *   "working_days": [1, 2, 3, 4, 5],
 *   "weekly_digest_day": 5,
 *   "weekend_skip": true
 * }
 */
export const UpdateReportScheduleBodySchema = z.object({
  /**
   * Daily report delivery time in HH:MM format, interpreted in workspace timezone.
   * @example "09:00"
   */
  daily_report_time: z
    .string()
    .regex(/^\d{2}:\d{2}$/, 'Must be HH:MM format.')
    .optional(),

  /**
   * Delivery channels.  At least one channel required.
   */
  report_channels: z
    .array(z.enum(['email', 'in_app']))
    .min(1, 'At least one channel required.')
    .optional(),

  /**
   * ISO weekday numbers for working days (1=Monday … 7=Sunday).
   * At least one day required.
   * @example [1, 2, 3, 4, 5]  // Mon–Fri
   * @example [1, 2, 3, 4, 5, 6, 7]  // All days
   */
  working_days: z
    .array(z.number().int().min(1).max(7))
    .min(1, 'At least one working day required.')
    .max(7)
    .optional(),

  /**
   * Day of week for the weekly digest (1=Monday … 7=Sunday).
   * Default: 5 (Friday).
   */
  weekly_digest_day: z.number().int().min(1).max(7).optional(),

  /**
   * When true, skip the daily report on weekend days with zero team activity.
   */
  weekend_skip: z.boolean().optional(),
}).refine(v => Object.keys(v).length > 0, { message: 'At least one field required.' });

export type UpdateReportScheduleBody = z.infer<typeof UpdateReportScheduleBodySchema>;

/**
 * GET /workspaces/:wsId/report-schedule response.
 */
export const ReportScheduleResponseSchema = z.object({
  workspace_id:      z.string().uuid(),
  timezone:          z.string(),   // IANA timezone, e.g. 'Asia/Calcutta'
  daily_report_time: z.string(),   // HH:MM
  report_channels:   z.array(z.enum(['email', 'in_app'])),
  working_days:      z.array(z.number().int()),
  weekly_digest_day: z.number().int(),
  weekend_skip:      z.boolean(),
  /** Next daily report trigger time in UTC ISO 8601. Null when no valid day found. */
  next_report_at:    z.string().datetime().nullable(),
  /** Number of holidays configured. */
  holidays_count:    z.number().int(),
});

export type ReportScheduleResponse = z.infer<typeof ReportScheduleResponseSchema>;

// ---------------------------------------------------------------------------
// Holiday calendar
// ---------------------------------------------------------------------------

/**
 * POST /workspaces/:wsId/holidays body.
 *
 * @example public holiday
 * { "date": "2026-10-02", "reason": "Gandhi Jayanti" }
 *
 * @example company holiday without reason
 * { "date": "2026-12-25" }
 */
export const CreateHolidayBodySchema = z.object({
  /**
   * Calendar date in YYYY-MM-DD format.
   * Interpreted in the workspace's timezone (not UTC).
   */
  date:   IsoDateSchema,
  reason: z.string().min(1).max(255).trim().optional(),
});

export type CreateHolidayBody = z.infer<typeof CreateHolidayBodySchema>;

export const HolidayResponseSchema = z.object({
  id:           z.string().uuid(),
  workspace_id: z.string().uuid(),
  date:         z.string(),         // YYYY-MM-DD
  reason:       z.string().nullable(),
  created_by:   z.string().uuid(),
  created_at:   z.string().datetime(),
});

export type HolidayResponse = z.infer<typeof HolidayResponseSchema>;

export const ListHolidaysQuerySchema = z.object({
  year:  z.coerce.number().int().min(2000).max(2100).optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
});

// ---------------------------------------------------------------------------
// Leave entries
// ---------------------------------------------------------------------------

/**
 * POST /memberships/:membershipId/leave body.
 *
 * @example single-day leave
 * { "start_date": "2026-06-10", "end_date": "2026-06-10", "reason": "Doctor appointment" }
 *
 * @example multi-day leave
 * { "start_date": "2026-08-01", "end_date": "2026-08-14", "reason": "Annual leave" }
 */
export const CreateLeaveEntryBodySchema = z.object({
  /**
   * First day of leave (inclusive), YYYY-MM-DD in workspace timezone.
   */
  start_date: IsoDateSchema,
  /**
   * Last day of leave (inclusive), YYYY-MM-DD in workspace timezone.
   * Must be >= start_date.
   */
  end_date:   IsoDateSchema,
  reason:     z.string().min(1).max(500).trim().optional(),
}).refine(
  v => v.end_date >= v.start_date,
  { message: 'end_date must be on or after start_date.', path: ['end_date'] },
);

export type CreateLeaveEntryBody = z.infer<typeof CreateLeaveEntryBodySchema>;

export const LeaveEntryResponseSchema = z.object({
  id:            z.string().uuid(),
  membership_id: z.string().uuid(),
  workspace_id:  z.string().uuid(),
  start_date:    z.string(),    // YYYY-MM-DD
  end_date:      z.string(),    // YYYY-MM-DD
  reason:        z.string().nullable(),
  logged_by:     z.string().uuid(),
  created_at:    z.string().datetime(),
});

export type LeaveEntryResponse = z.infer<typeof LeaveEntryResponseSchema>;

export const ListLeaveQuerySchema = z.object({
  from_date: IsoDateSchema.optional(),
  to_date:   IsoDateSchema.optional(),
}).refine(
  v => !v.from_date || !v.to_date || v.to_date >= v.from_date,
  { message: 'to_date must be on or after from_date.', path: ['to_date'] },
);
