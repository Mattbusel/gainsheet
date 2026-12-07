// The public key that signs every Gainsheet statement.
import { publicKey } from "../lib/sign.js";

export default function handler(req, res) {
  res.setHeader("Cache-Control", "public, s-maxage=3600");
  return res.status(200).json({ ...publicKey(), signed_message: "UTF-8 bytes of statement.payload, FIPS context string = statement.context" });
}
