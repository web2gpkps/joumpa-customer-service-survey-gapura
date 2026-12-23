// Klasifikasi tanpa jaringan. Masukan JSON (satu objek atau array) dari stdin atau berkas:
//   echo '{"improve":"Sangat kotor"}' | node scripts/klasifikasi.mjs
//   node scripts/klasifikasi.mjs contoh.json
// Isian: improve, suggestion, issueYes (true/false), nps (0-10), scores (nilai tiap butir 1-5).
import fs from "node:fs";
import "./ts-hook.mjs";

const { classify } = await import("../src/lib/followup/classify.ts");
const { LOW_ITEM_MAX } = await import("../src/lib/followup/types.ts");

const data = JSON.parse(fs.readFileSync(process.argv[2] ?? 0, "utf8"));
const run = ({ improve = "", suggestion = "", issueYes = false, nps = null, scores = [] }) => {
  const index = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
  const lowItems = scores.flatMap((score, k) => (score <= LOW_ITEM_MAX ? [{ no: k + 1, text: "", score }] : []));
  const c = classify({ index, nps, issueYes, improve, suggestion, lowItems });
  return { kategori: c.klass ?? "Apresiasi", prioritas: c.priority, keluhan: c.complaint, alasan: c.reasons };
};
console.log(JSON.stringify(Array.isArray(data) ? data.map(run) : run(data), null, 2));
