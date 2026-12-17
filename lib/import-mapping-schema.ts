import { z } from "zod";

// Validates a stored import mapping (ImportProfile.config), so the JSON column
// is always well-formed. Shared by the import-profile actions and restore.
export const mappingSchema = z.object({
  amountMode: z.enum(["single", "split"]),
  dateColumn: z.string().max(200).nullable(),
  amountColumn: z.string().max(200).nullable(),
  expenseSign: z.enum(["negative", "positive"]),
  debitColumn: z.string().max(200).nullable(),
  creditColumn: z.string().max(200).nullable(),
  descriptionColumns: z.array(z.string().max(200)).max(20),
  categoryColumn: z.string().max(200).nullable(),
  labelCleanup: z.string().max(200).default(""),
  dateFormat: z.enum(["auto", "DMY", "MDY", "YMD"]),
  decimalSeparator: z.enum([",", "."]),
  thousandsSeparator: z.enum([",", ".", " ", "'", "none"]),
});
