// The result summary is built by code, not by the model: a model reply could paste whole emails into it,
// answer in the wrong language, or claim drafts were saved when they were not.
type Text = { ready: (n: number) => string; missing: string; excluded: (n: number) => string; rows: (n: number) => string; unknown: string; approve: string };

const TEXT: Record<string, Text> = {
  english: {
    ready: (n) => `Drafts ready: ${n}.`, missing: "Not drafted, run again", excluded: (n) => `Skipped on purpose: ${n} (reasons below).`,
    rows: (n) => `Rows that could not be read: ${n}.`, unknown: "Not found in the sheet", approve: "Review and approve each draft. Nothing has been sent.",
  },
  hindi: {
    ready: (n) => `तैयार ड्राफ़्ट: ${n}।`, missing: "ड्राफ़्ट नहीं बने, दोबारा चलाएँ", excluded: (n) => `जानबूझकर छोड़े गए: ${n} (कारण नीचे दिए हैं)।`,
    rows: (n) => `न पढ़ी जा सकी पंक्तियाँ: ${n}।`, unknown: "शीट में नहीं मिला", approve: "हर ड्राफ़्ट को जाँचकर मंज़ूरी दें। अभी कुछ भी भेजा नहीं गया है।",
  },
  telugu: {
    ready: (n) => `సిద్ధంగా ఉన్న డ్రాఫ్ట్‌లు: ${n}.`, missing: "డ్రాఫ్ట్ కాలేదు, మళ్ళీ రన్ చేయండి", excluded: (n) => `కావాలని వదిలేసినవి: ${n} (కారణాలు కింద ఉన్నాయి).`,
    rows: (n) => `చదవలేకపోయిన వరుసలు: ${n}.`, unknown: "షీట్‌లో కనబడలేదు", approve: "ప్రతి డ్రాఫ్ట్‌ను పరిశీలించి ఆమోదించండి. ఇంకా ఏదీ పంపలేదు.",
  },
  tamil: {
    ready: (n) => `தயாரான வரைவுகள்: ${n}.`, missing: "வரைவு உருவாகவில்லை, மீண்டும் இயக்கவும்", excluded: (n) => `வேண்டுமென்றே தவிர்க்கப்பட்டவை: ${n} (காரணங்கள் கீழே).`,
    rows: (n) => `படிக்க முடியாத வரிசைகள்: ${n}.`, unknown: "தாளில் இல்லை", approve: "ஒவ்வொரு வரைவையும் சரிபார்த்து அங்கீகரிக்கவும். இதுவரை எதுவும் அனுப்பப்படவில்லை.",
  },
  spanish: {
    ready: (n) => `Borradores listos: ${n}.`, missing: "Sin borrador, vuelva a ejecutar", excluded: (n) => `Omitidas a propósito: ${n} (motivos abajo).`,
    rows: (n) => `Filas que no se pudieron leer: ${n}.`, unknown: "No está en la hoja", approve: "Revise y apruebe cada borrador. No se ha enviado nada.",
  },
};

/** Invoice numbers named in the request (like INV-999) that share a prefix with the sheet but are not in it. */
export function unknownIds(request: string, ids: string[]): string[] {
  const prefixes = new Set(ids.map((id) => id.match(/^([A-Za-z]+)-\d+$/)?.[1].toUpperCase()).filter(Boolean));
  const known = new Set(ids.map((id) => id.toUpperCase()));
  const named = (request.match(/\b[A-Za-z]+-\d+\b/g) ?? []).map((s) => s.toUpperCase());
  return Array.from(new Set(named.filter((s) => prefixes.has(s.split("-")[0]) && !known.has(s))));
}

export function buildSummary(language: string, c: { drafted: number; undrafted: string[]; excluded: number; badRows: number; unknown: string[] }): string {
  const t = TEXT[language.trim().toLowerCase()] ?? TEXT.english;
  return [
    t.ready(c.drafted),
    c.undrafted.length ? `${t.missing}: ${c.undrafted.join(", ")}` : "",
    c.excluded ? t.excluded(c.excluded) : "",
    c.badRows ? t.rows(c.badRows) : "",
    c.unknown.length ? `${t.unknown}: ${c.unknown.join(", ")}` : "",
    c.drafted ? t.approve : "",
  ].filter(Boolean).join("\n");
}
