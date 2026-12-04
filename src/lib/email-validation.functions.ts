import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

const verifyEmailSchema = z.object({
  email: z.string().trim().min(3).max(255),
});

/**
 * Valida en el servidor que un correo electrónico sea real (no desechable, no de prueba,
 * y con registros DNS MX activos) antes de permitir el registro de cuenta.
 */
export const verifyRealEmail = createServerFn({ method: "POST" })
  .validator((input: z.infer<typeof verifyEmailSchema>) => verifyEmailSchema.parse(input))
  .handler(async ({ data }) => {
    const { validateRealEmail } = await import("@/lib/email-validation.server");
    return validateRealEmail(data.email);
  });
