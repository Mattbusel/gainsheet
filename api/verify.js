// POST a statement (the JSON file the app downloads) and get the server-side check back.
// The /verify page does the same check in the browser without trusting this endpoint.
import { verifyEnvelope } from "../lib/sign.js";
import { checkOwnership } from "../lib/sol.js";

export default function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST the statement JSON" });
  let env = req.body;
  if (typeof env === "string") {
    try {
      env = JSON.parse(env);
    } catch {
      return res.status(400).json({ error: "Body is not JSON" });
    }
  }
  if (env && env.statement) env = env.statement;
  const sig = verifyEnvelope(env);
  let ownership = null;
  if (sig.valid) {
    try {
      const p = JSON.parse(env.payload);
      if (p.ownership) ownership = checkOwnership(p.wallet, p.ownership.message, p.ownership.signature_b58, Date.now(), { checkAge: false });
    } catch {
      /* payload is signed JSON; a parse failure cannot happen for a valid signature */
    }
  }
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json({ ...sig, ownership });
}
