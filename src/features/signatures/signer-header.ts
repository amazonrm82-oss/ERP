import "server-only";

import { SIGNER_HEADER_MAX, type SignerValues } from "@/features/document-templates/signer-fields";

/**
 * SGN-05: the signer's values as the request header the database reads (app.signer_field_input): base64url of the JSON
 * object, or null when it would be longer than the database accepts (the sign call is then not made).
 */
export function signerHeaderValue(values: SignerValues): string | null {
  const encoded = Buffer.from(JSON.stringify(values), "utf8").toString("base64url");
  return encoded.length <= SIGNER_HEADER_MAX ? encoded : null;
}
