import { z } from 'zod';

export const ServicePricingModelEnum = z.enum(['FIXED', 'HOURLY', 'QUOTE', 'MILESTONE_BASED']);
export type ServicePricingModel = z.infer<typeof ServicePricingModelEnum>;

export const ServiceLocationTypeEnum = z.enum(['VIRTUAL', 'MERCHANT_LOCATION', 'CLIENT_LOCATION']);
export type ServiceLocationType = z.infer<typeof ServiceLocationTypeEnum>;

export const IntakeQuestionTypeEnum = z.enum([
  'TEXT',
  'TEXTAREA',
  'SELECT',
  'MULTISELECT',
  'DATE',
  'FILE_UPLOAD',
  'CHECKBOX',
]);
export type IntakeQuestionType = z.infer<typeof IntakeQuestionTypeEnum>;

export const IntakeQuestionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
  type: IntakeQuestionTypeEnum,
  required: z.boolean().default(false),
  options: z.array(z.string()).optional(), // Provided when type is SELECT or MULTISELECT
  placeholder: z.string().optional(),
  validationRegex: z.string().optional(),
});
export type IntakeQuestion = z.infer<typeof IntakeQuestionSchema>;

export const IntakeAnswerSchema = z.object({
  questionId: z.string().min(1),
  answer: z.union([
    z.string(),
    z.array(z.string()),
    z.boolean(),
    z.number().finite(),
  ]),
});
export type IntakeAnswer = z.infer<typeof IntakeAnswerSchema>;

export const ServiceMilestoneTemplateSchema = z.object({
  index: z.number().int().nonnegative(),
  title: z.string().min(1),
  description: z.string().optional(),
  percentageOfFee: z.number().min(1).max(100),
  estimatedDurationDays: z.number().int().positive().optional(),
});
export type ServiceMilestoneTemplate = z.infer<typeof ServiceMilestoneTemplateSchema>;

// Alias for ServiceMilestoneSchema to satisfy interface requirements
export const ServiceMilestoneSchema = ServiceMilestoneTemplateSchema;
export type ServiceMilestone = ServiceMilestoneTemplate;

export const ServiceSchema = z.object({
  id: z.string().min(1),
  storeId: z.string().min(1),
  productId: z.string().min(1), // Bound 1:1 to parent product record
  durationMinutes: z.number().int().positive(),
  bufferMinutesBefore: z.number().int().nonnegative().default(15),
  bufferMinutesAfter: z.number().int().nonnegative().default(15),
  minNoticeHours: z.number().int().nonnegative().default(24),
  maxNoticeDays: z.number().int().positive().default(60),
  pricingModel: ServicePricingModelEnum.default('FIXED'),
  locationType: ServiceLocationTypeEnum.default('VIRTUAL'),
  locationAddress: z.string().optional(),
  maxConcurrentBookings: z.number().int().positive().default(1),
  timezone: z.string().default('UTC'), // IANA timezone string e.g. "America/New_York"
  intakeQuestions: z.array(IntakeQuestionSchema).default([]),
  milestoneTemplates: z.array(ServiceMilestoneTemplateSchema).default([]),
  requiresEscrowApproval: z.boolean().default(true),
  cancellationNoticeHours: z.number().int().nonnegative().default(24),
  createdAt: z.coerce.date().default(() => new Date()),
  updatedAt: z.coerce.date().default(() => new Date()),
});
export type Service = z.infer<typeof ServiceSchema>;

export const BookingSlotStatusEnum = z.enum([
  'RESERVED',
  'CONFIRMED',
  'COMPLETED',
  'CANCELLED',
  'RESCHEDULED',
]);
export type BookingSlotStatus = z.infer<typeof BookingSlotStatusEnum>;

export const AppointmentSlotSchema = z.object({
  id: z.string().min(1),
  serviceId: z.string().min(1),
  storeId: z.string().min(1),
  orderId: z.string().optional(),
  customerEmail: z.string().email(),
  customerName: z.string().min(1),
  customerPhone: z.string().optional(),
  startUtc: z.coerce.date(),
  endUtc: z.coerce.date(),
  timezone: z.string().default('UTC'),
  status: BookingSlotStatusEnum.default('RESERVED'),
  intakeAnswers: z.array(IntakeAnswerSchema).default([]),
  meetingUrl: z.string().url().optional(),
  notes: z.string().optional(),
  createdAt: z.coerce.date().default(() => new Date()),
  updatedAt: z.coerce.date().default(() => new Date()),
});
export type AppointmentSlot = z.infer<typeof AppointmentSlotSchema>;

// Alias for ServiceBookingSchema
export const ServiceBookingSchema = AppointmentSlotSchema;
export type ServiceBooking = AppointmentSlot;
