import nodemailer from "nodemailer";

const DB_URL = (process.env.FIREBASE_DB_URL || "").replace(/\/+$/, "");
const DB_SECRET = process.env.FIREBASE_DB_SECRET || "";
const NODE_PATH = "pegasusAosPazar";

const TIME_SLOTS = [
  { id: "10:00-13:00", label: "10:00 – 13:00" },
  { id: "14:00-17:00", label: "14:00 – 17:00" },
  { id: "17:30-20:30", label: "17:30 – 20:30" }
];
const VALID_SLOTS = new Set(TIME_SLOTS.map((s) => s.id));

function dbEndpoint() {
  const base = `${DB_URL}/${NODE_PATH}.json`;
  return DB_SECRET ? `${base}?auth=${encodeURIComponent(DB_SECRET)}` : base;
}

async function fetchState() {
  const res = await fetch(dbEndpoint());
  if (!res.ok) throw new Error(`Firebase okuma hatasi: ${res.status}`);
  return await res.json();
}

async function saveState(data) {
  const res = await fetch(dbEndpoint(), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });
  if (!res.ok) throw new Error(`Firebase yazma hatasi: ${res.status}`);
}

function getLockedCandidatesForSlot(state, slotId) {
  const users = state.users || {};
  const availability = state.availability || {};
  const userLocks = state.userLocks || {};
  const result = [];

  for (const username of Object.keys(users)) {
    if (!userLocks[username]) continue;
    const slots = Array.isArray(availability[username]) ? availability[username] : [];
    if (slots.includes(slotId) && !result.includes(username)) {
      result.push(username);
    }
  }
  return result;
}

async function sendEmails(logs) {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) {
    console.log("SMTP ayarlari eksik, mail gonderilmedi.");
    return logs;
  }

  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: Number(process.env.SMTP_PORT || 587) === 465,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    }
  });

  for (const log of logs) {
    if (!log.toEmail) {
      log.status = "E-Posta Eksik";
      continue;
    }
    try {
      await transporter.sendMail({
        from: process.env.SMTP_FROM || process.env.SMTP_USER,
        to: log.toEmail,
        subject: log.subject,
        text: log.message
      });
      log.status = "Gonderildi";
    } catch (err) {
      console.error(`Mail hatasi (${log.toEmail}):`, err.message);
      log.status = "Gonderim Hatasi";
    }
  }
  return logs;
}

async function main() {
  if (!DB_URL) {
    console.log("FIREBASE_DB_URL tanimli degil.");
    return;
  }

  const state = await fetchState();
  if (!state || typeof state !== "object") {
    console.log("Veritabaninda kayitli veri bulunamadi.");
    return;
  }

  if (state.matchesLocked) {
    console.log("Eslesmeler zaten kilitli.");
    return;
  }

  const matchedUsers = new Set();
  const newMatches = [];
  const emailLogs = [];
  const venue = (state.settings && state.settings.venueName) || "Pegasus Oyuncak";

  for (const slot of TIME_SLOTS) {
    const candidates = getLockedCandidatesForSlot(state, slot.id).filter(
      (u) => VALID_SLOTS.has(slot.id) && !matchedUsers.has(u)
    );

    for (let i = 0; i + 1 < candidates.length; i += 2) {
      const p1 = candidates[i];
      const p2 = candidates[i + 1];
      matchedUsers.add(p1);
      matchedUsers.add(p2);

      const matchId = `${slot.id}-${p1}-${p2}`;
      newMatches.push({
        id: matchId,
        slotId: slot.id,
        slotLabel: slot.label,
        player1: p1,
        player2: p2,
        venue
      });

      for (const { toUser, oppUser } of [
        { toUser: p1, oppUser: p2 },
        { toUser: p2, oppUser: p1 }
      ]) {
        const uObj = (state.users && state.users[toUser]) || {};
        const oObj = (state.users && state.users[oppUser]) || {};
        emailLogs.push({
          id: `${matchId}-${toUser}`,
          toUsername: toUser,
          toEmail: uObj.email || "",
          opponent: oppUser,
          slotLabel: slot.label,
          subject: `Pazar AoS Eslesmesi (${slot.label}) - Rakibiniz: ${oppUser}`,
          message:
            `Merhaba ${toUser},\n\n` +
            `Pegasus Age of Sigmar Pazar Oyun Eslesmeleri kapsaminda rakibiniz belirlendi:\n` +
            `- Saat Dilimi: ${slot.label}\n` +
            `- Rakibiniz: ${oppUser} (${oObj.faction || "Belirtilmedi"})\n` +
            `- Mekan: ${venue}\n\n` +
            `Iyi oyunlar!`,
          status: "Bekliyor"
        });
      }
    }
  }

  if (!newMatches.length) {
    console.log("Eslesecek yeterli kilitli oyuncu cifti bulunamadi.");
    return;
  }

  state.matches = newMatches;
  state.emailLogs = await sendEmails(emailLogs);
  state.matchesLocked = true;
  state.lastMatchRun = new Date().toLocaleString("tr-TR", { timeZone: "Europe/Istanbul" });

  await saveState(state);
  console.log(`${newMatches.length} mac olusturuldu ve kilitlendi.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
