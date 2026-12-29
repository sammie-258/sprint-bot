const express = require('express');
const crypto = require('crypto');

const UserProfile = require('../models/UserProfile');
const PersonalGoal = require('../models/PersonalGoal');
const DailyStats = require('../models/DailyStats');
const SprintRecord = require('../models/SprintRecord');
const StreakFreeze = require('../models/StreakFreeze');
const Blacklist = require('../models/Blacklist');
const Feedback = require('../models/Feedback');
const Announcement = require('../models/Announcement');

const {
    getRank,
    getNextRank,
    getMaxFreezes,
    getDurationString,
    getLagosDateString,
    getCurrentLagosWeekDates,
    getCurrentLagosMonthPrefix,
    BADGE_DEFS,
    checkAndUpdateGoals,
    getActiveGoalsProgress,
    calculateUserWrapped
} = require('../utils/helpers');
const { isFcmConfigured } = require('../utils/fcm');

const TIMEZONE = 'Africa/Lagos';
const MAX_AVATAR_LENGTH = 100000; // ~75 KB binary image (Data URI)
const MAX_SESSIONS_PER_USER = 5;
const MAX_FCM_TOKENS_PER_USER = 5;

const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const generateSessionToken = () => crypto.randomBytes(32).toString('hex');
const generatePin = () => Math.floor(1000 + Math.random() * 9000).toString();

// In-memory rate limiters (lightweight, periodic sweep)
const loginAttempts = new Map();    // key -> { count, resetAt }
const registerAttempts = new Map(); // ip  -> { count, resetAt }

setInterval(() => {
    const now = Date.now();
    for (const [k, v] of loginAttempts.entries()) {
        if (now > v.resetAt) loginAttempts.delete(k);
    }
    for (const [k, v] of registerAttempts.entries()) {
        if (now > v.resetAt) registerAttempts.delete(k);
    }
}, 10 * 60 * 1000).unref();

function getClientIp(req) {
    const fwd = req.headers['x-forwarded-for'];
    if (fwd) return String(fwd).split(',')[0].trim();
    return req.ip || req.socket?.remoteAddress || 'unknown';
}

function checkRateBucket(map, key, maxAttempts, windowMs) {
    const now = Date.now();
    const rec = map.get(key);
    if (!rec || now > rec.resetAt) {
        return { allowed: true, retryAfterSec: 0 };
    }
    if (rec.count >= maxAttempts) {
        return { allowed: false, retryAfterSec: Math.ceil((rec.resetAt - now) / 1000) };
    }
    return { allowed: true, retryAfterSec: 0 };
}

function recordRateHit(map, key, windowMs) {
    const now = Date.now();
    const rec = map.get(key);
    if (!rec || now > rec.resetAt) {
        map.set(key, { count: 1, resetAt: now + windowMs });
    } else {
        rec.count += 1;
    }
}

function escapeRegex(str) {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizePhoneLookup(rawInput) {
    const raw = String(rawInput || '').trim();
    const digits = raw.includes('@') ? raw.split('@')[0].replace(/\D/g, '') : raw.replace(/\D/g, '');
    const digitVariants = new Set();
    if (digits) {
        digitVariants.add(digits);
        // Handle local Nigerian 0XXXXXXXXXX <-> 234XXXXXXXXXX seamlessly
        if (/^0\d{10}$/.test(digits)) {
            digitVariants.add('234' + digits.slice(1));
        } else if (/^234\d{10}$/.test(digits)) {
            digitVariants.add('0' + digits.slice(3));
        }
    }
    const candidates = new Set();
    if (raw) candidates.add(raw);
    for (const d of digitVariants) {
        candidates.add(d);
        candidates.add(`${d}@s.whatsapp.net`);
        candidates.add(`${d}@lid`);
        candidates.add(`${d}@c.us`);
    }
    return {
        raw,
        digits,
        digitVariants: Array.from(digitVariants),
        candidates: Array.from(candidates)
    };
}

async function resolveProfileByIdentifier(rawInput, appState, optionalPin = null) {
    const { raw, digits, digitVariants, candidates } = normalizePhoneLookup(rawInput);

    // 1. Direct lookup by phoneNumber or userId (covers both real phone numbers AND WhatsApp @lid UIDs)
    if (candidates.length > 0) {
        const direct = await UserProfile.findOne({
            $or: [
                ...(digitVariants.length ? [{ phoneNumber: { $in: digitVariants } }] : []),
                { userId: { $in: candidates } }
            ]
        });
        if (direct) return direct;
    }

    // 2. Check in-memory LID <-> Phone map (populated from WhatsApp group metadata)
    const lidPhoneMap = appState?.lidPhoneMap;
    if (lidPhoneMap && digitVariants.length > 0) {
        for (const d of digitVariants) {
            const mappedLid = lidPhoneMap.get(d);
            if (mappedLid) {
                const prof = await UserProfile.findOne({ userId: mappedLid });
                if (prof) {
                    if (!prof.phoneNumber) {
                        prof.phoneNumber = d;
                        await prof.save().catch(() => {});
                    }
                    return prof;
                }
            }
        }
    }

    // 3. Live WhatsApp group participant fallback (extracts LID from real phone number on demand)
    if (digitVariants.length > 0 && appState?.sock && appState?.isConnected) {
        try {
            const groups = await appState.sock.groupFetchAllParticipating();
            const wanted = new Set(digitVariants);
            let matchedLid = null;
            let matchedPhone = null;

            for (const data of Object.values(groups || {})) {
                for (const p of (data.participants || [])) {
                    const lid = p.lid || (p.id && p.id.endsWith('@lid') ? p.id : null);
                    const pnJid = p.jid || p.phoneNumber || (p.id && p.id.endsWith('@s.whatsapp.net') ? p.id : null);
                    if (lid && pnJid) {
                        const pnDigits = String(pnJid).split('@')[0].split(':')[0].replace(/\D/g, '');
                        if (lidPhoneMap && pnDigits.length >= 7) lidPhoneMap.set(pnDigits, lid);
                        if (wanted.has(pnDigits)) {
                            matchedLid = lid;
                            matchedPhone = pnDigits;
                        }
                    }
                }
            }

            if (matchedLid) {
                const prof = await UserProfile.findOne({ userId: matchedLid });
                if (prof) {
                    prof.phoneNumber = matchedPhone;
                    await prof.save().catch(() => {});
                    return prof;
                }
            }
        } catch (e) {
            console.log('⚠️ Live LID lookup skipped:', e.message);
        }
    }

    // 4. Display Name + PIN fallback (for login when WhatsApp hides phone number behind @lid)
    if (optionalPin && raw.length >= 2) {
        const nameMatches = await UserProfile.find({
            name: { $regex: `^${escapeRegex(raw)}$`, $options: 'i' },
            webPin: optionalPin
        }).limit(2);
        if (nameMatches.length === 1) return nameMatches[0];
    }

    return null;
}

async function checkActiveBan(userId) {
    const ban = await Blacklist.findOne({ userId });
    if (!ban) return null;
    if (ban.expiresAt && new Date(ban.expiresAt) <= new Date()) {
        await Blacklist.deleteOne({ _id: ban._id }).catch(() => {});
        return null;
    }
    return {
        reason: ban.reason || 'Suspended by admin',
        expiresAt: ban.expiresAt || null
    };
}

function updateActivityLogMask(currentLog, prevActiveDate, todayStr) {
    let bits = (currentLog && currentLog.length === 35 ? currentLog : '0'.repeat(35)).split('');
    if (!prevActiveDate) {
        bits[0] = '1';
        return bits.join('');
    }
    if (prevActiveDate === todayStr) {
        bits[0] = '1';
        return bits.join('');
    }
    const lastMs = new Date(`${prevActiveDate}T00:00:00Z`).getTime();
    const currMs = new Date(`${todayStr}T00:00:00Z`).getTime();
    const diffDays = Math.round((currMs - lastMs) / 86400000);
    if (diffDays <= 0) {
        bits[0] = '1';
        return bits.join('');
    }
    const shift = Math.min(diffDays, 35);
    const pad = Array(shift).fill('0');
    pad[0] = '1';
    return pad.concat(bits).slice(0, 35).join('');
}

function collectEligibleBadges(profile, extraKeys = []) {
    const earned = new Set(profile.badges || []);
    const newlyUnlocked = [];
    const t = profile.totalWordsAllTime || 0;
    const s = profile.currentStreak || 0;

    const checks = [
        [t > 0, 'first_log'],
        [s >= 7, 'streak_7'],
        [s >= 30, 'streak_30'],
        [s >= 100, 'streak_100'],
        [t >= 10000, 'words_10k'],
        [t >= 100000, 'words_100k'],
        [t >= 250000, 'words_250k'],
        [t >= 500000, 'words_500k'],
        [t >= 1000000, 'novel_god'],
        [t >= 5000000, 'words_5m'],
        [t >= 10000000, 'words_10m'],
        [t >= 20000000, 'words_20m']
    ];

    const oneYearAgo = new Date();
    oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
    if (profile.joinedAt && profile.joinedAt <= oneYearAgo) {
        checks.push([true, 'bot_anniversary']);
    }

    for (const k of extraKeys) {
        checks.push([true, k]);
    }

    for (const [cond, key] of checks) {
        if (cond && !earned.has(key)) {
            earned.add(key);
            profile.badges.push(key);
            const def = BADGE_DEFS.find(b => b.key === key);
            if (def) newlyUnlocked.push(def);
        }
    }

    return newlyUnlocked;
}

async function buildUserPayload(profile) {
    const todayStr = getLagosDateString();
    const weekDates = getCurrentLagosWeekDates();
    const monthPrefix = getCurrentLagosMonthPrefix();

    const [todayAgg, weekAgg, monthAgg, freezeDoc] = await Promise.all([
        DailyStats.aggregate([
            { $match: { userId: profile.userId, date: todayStr } },
            { $group: { _id: null, total: { $sum: '$words' } } }
        ]),
        DailyStats.aggregate([
            { $match: { userId: profile.userId, date: { $in: weekDates } } },
            { $group: { _id: null, total: { $sum: '$words' } } }
        ]),
        DailyStats.aggregate([
            { $match: { userId: profile.userId, date: { $regex: '^' + monthPrefix } } },
            { $group: { _id: null, total: { $sum: '$words' } } }
        ]),
        StreakFreeze.findOne({ userId: profile.userId })
    ]);

    const totalWords = profile.totalWordsAllTime || 0;
    const rank = getRank(totalWords);
    const nextRankObj = getNextRank(totalWords);
    const maxFreezes = getMaxFreezes(rank);

    const badgeObjects = (profile.badges || [])
        .map(key => BADGE_DEFS.find(b => b.key === key))
        .filter(Boolean);

    return {
        userId: profile.userId,
        phone: profile.phoneNumber || profile.userId.split('@')[0],
        writerId: profile.userId.split('@')[0],
        name: profile.name || profile.userId.split('@')[0],
        bio: profile.bio || '',
        avatar: profile.avatar || null,
        rank,
        nextRank: nextRankObj ? {
            name: nextRankObj.name,
            threshold: nextRankObj.threshold,
            pct: Number(Math.min(100, (totalWords / nextRankObj.threshold) * 100).toFixed(1)),
            wordsLeft: Math.max(0, nextRankObj.threshold - totalWords)
        } : null,
        totalWords,
        todayWords: todayAgg[0]?.total || 0,
        weekWords: weekAgg[0]?.total || 0,
        monthWords: monthAgg[0]?.total || 0,
        currentStreak: profile.currentStreak || 0,
        bestStreak: profile.bestStreak || 0,
        lastActiveDate: profile.lastActiveDate || null,
        freezesAvailable: freezeDoc?.freezesAvailable || 0,
        maxFreezes,
        fishScales: freezeDoc?.fishScales || 0,
        badges: badgeObjects,
        allBadgesCount: BADGE_DEFS.length,
        activityLog: profile.activityLog || '0'.repeat(35),
        bestSprintWords: profile.bestSprintWords || 0,
        bestSprintWpm: profile.bestSprintWpm || 0,
        sprintCount: profile.sprintCount || 0,
        totalSprintWords: profile.totalSprintWords || 0,
        joinedAt: profile.joinedAt || null,
        source: profile.source || 'whatsapp',
        notificationPrefs: {
            streakReminders: profile.notificationPrefs?.streakReminders !== false,
            broadcasts: profile.notificationPrefs?.broadcasts !== false,
            goalMilestones: profile.notificationPrefs?.goalMilestones !== false,
            reminderTime: profile.notificationPrefs?.reminderTime || '20:00'
        }
    };
}

async function applyWordLog(profile, words, sourceGroupId = 'App_Log', extraBadgeKeys = []) {
    const todayStr = getLagosDateString();
    const yesterdayStr = getLagosDateString(Date.now() - 86400000);

    // 1. Update DailyStats (prefer today's existing doc, else create App_Log doc)
    let dailyDoc = await DailyStats.findOne({ userId: profile.userId, date: todayStr });
    if (!dailyDoc) {
        dailyDoc = await DailyStats.create({
            userId: profile.userId,
            name: profile.name || profile.userId.split('@')[0],
            groupId: sourceGroupId,
            date: todayStr,
            words: 0
        });
    }
    dailyDoc.words += words;
    dailyDoc.name = profile.name || dailyDoc.name;
    dailyDoc.timestamp = new Date();
    await dailyDoc.save();

    // 2. Update streak, rank, total words & 35-day activity bitmask
    const oldRank = getRank(profile.totalWordsAllTime || 0);
    const prevActive = profile.lastActiveDate;

    if (!prevActive) {
        profile.currentStreak = 1;
    } else if (prevActive === todayStr) {
        if ((profile.currentStreak || 0) === 0) profile.currentStreak = 1;
    } else if (prevActive === yesterdayStr) {
        profile.currentStreak = (profile.currentStreak || 0) + 1;
    } else {
        profile.currentStreak = 1;
    }

    profile.bestStreak = Math.max(profile.bestStreak || 0, profile.currentStreak || 0);
    profile.activityLog = updateActivityLogMask(profile.activityLog, prevActive, todayStr);
    profile.lastActiveDate = todayStr;
    profile.totalWordsAllTime = (profile.totalWordsAllTime || 0) + words;
    profile.isInactive = false;

    const newRank = getRank(profile.totalWordsAllTime);
    const rankUp = oldRank !== newRank ? newRank : null;
    const newBadges = collectEligibleBadges(profile, extraBadgeKeys);

    await profile.save();

    // 3. Update ALL active goals (day / week / month / open)
    const goalResult = await checkAndUpdateGoals(profile.userId, words, profile.name, todayStr);
    const activeGoals = await getActiveGoalsProgress(profile.userId, todayStr);

    return {
        rankUp,
        newBadges,
        goalMessages: goalResult?.logMessages || [],
        activeGoals
    };
}

module.exports = function (appState) {
    const router = express.Router();

    // ── AUTH MIDDLEWARE FOR /api/user/* ─────────────────────────────────────
    const requireUser = async (req, res, next) => {
        try {
            const authHeader = req.headers.authorization || '';
            const match = authHeader.match(/^Bearer\s+(.+)$/i);
            if (!match || !match[1]) {
                return res.status(401).json({ error: 'Authentication required' });
            }
            const tokenHash = hashToken(match[1].trim());
            const profile = await UserProfile.findOne({ 'appTokens.tokenHash': tokenHash });
            if (!profile) {
                return res.status(401).json({ error: 'Session expired. Please sign in again.' });
            }
            if (profile.isArchived) {
                return res.status(403).json({ error: 'This writer account is archived. Contact admin.' });
            }
            const ban = await checkActiveBan(profile.userId);
            if (ban) {
                return res.status(403).json({
                    error: `Account suspended: ${ban.reason}`,
                    isBanned: true,
                    banInfo: ban
                });
            }

            // Touch lastUsedAt asynchronously (non-blocking)
            UserProfile.updateOne(
                { _id: profile._id, 'appTokens.tokenHash': tokenHash },
                { $set: { 'appTokens.$.lastUsedAt': new Date() } }
            ).catch(() => {});

            req.userProfile = profile;
            req.userId = profile.userId;
            req.tokenHash = tokenHash;
            next();
        } catch (e) {
            console.error('requireUser error:', e);
            res.status(500).json({ error: 'Authentication error' });
        }
    };

    // ── PUBLIC: APP VERSION / SELF-UPDATE CHECK ─────────────────────────────
    router.get('/api/app/version', (req, res) => {
        const baseUrl = process.env.BASE_URL || process.env.RENDER_EXTERNAL_URL || 'https://sprint-bot-9bll.onrender.com';
        const apkUrl = (process.env.APP_APK_URL || '').trim() || null;
        const explicitDownloadUrl = (process.env.APP_DOWNLOAD_URL || '').trim();
        res.json({
            latestVersionCode: parseInt(process.env.APP_LATEST_VERSION_CODE || '1', 10),
            latestVersionName: process.env.APP_LATEST_VERSION_NAME || '1.0.0',
            minSupportedVersionCode: parseInt(process.env.APP_MIN_VERSION_CODE || '1', 10),
            isAvailable: Boolean(apkUrl),
            apkUrl,
            fileSize: process.env.APP_APK_SIZE || '~12 MB',
            minAndroid: process.env.APP_MIN_ANDROID || 'Android 8.0+',
            downloadUrl: explicitDownloadUrl || apkUrl || `${baseUrl}/download`,
            releaseNotes: process.env.APP_RELEASE_NOTES || 'Initial release of SprintBot — log words, track streaks, set goals, run solo sprints, and get live push notifications.',
            forceUpdate: process.env.APP_FORCE_UPDATE === 'true',
            fcmEnabled: isFcmConfigured()
        });
    });

    // ── PUBLIC: LOGIN (EXISTING WRITER WITH PHONE, WRITER ID, OR NAME + 4-DIGIT PIN) ──
    router.post('/api/user/login', async (req, res) => {
        try {
            const { phone, pin, deviceName } = req.body || {};
            const rawInput = String(phone || '').trim();
            const { digits } = normalizePhoneLookup(rawInput);
            const cleanPin = String(pin || '').trim();

            if (!rawInput || rawInput.length < 2) {
                return res.status(400).json({ error: 'Enter your phone number, Writer ID (from !profile), or display name.' });
            }
            if (!/^\d{4}$/.test(cleanPin)) {
                return res.status(400).json({ error: 'Enter your 4-digit PIN.' });
            }

            const ip = getClientIp(req);
            const rateKey = `${ip}:${digits || rawInput.toLowerCase()}`;
            const rate = checkRateBucket(loginAttempts, rateKey, 8, 15 * 60 * 1000);
            if (!rate.allowed) {
                return res.status(429).json({ error: `Too many failed attempts. Try again in ${Math.ceil(rate.retryAfterSec / 60)} minute(s).` });
            }

            const profile = await resolveProfileByIdentifier(rawInput, appState, cleanPin);
            if (!profile) {
                recordRateHit(loginAttempts, rateKey, 15 * 60 * 1000);
                return res.status(404).json({
                    error: 'No writer account found for that phone number. Try your Writer ID (the number at the end of your !profile link) or your Display Name — or use Create Account if you are new!'
                });
            }
            if (profile.isArchived) {
                return res.status(403).json({ error: 'This account is archived. Please contact admin.' });
            }
            const ban = await checkActiveBan(profile.userId);
            if (ban) {
                return res.status(403).json({ error: `Account suspended: ${ban.reason}`, isBanned: true, banInfo: ban });
            }

            if (!profile.webPin) {
                profile.webPin = generatePin();
                await profile.save();
            }

            if (String(profile.webPin).trim() !== cleanPin) {
                recordRateHit(loginAttempts, rateKey, 15 * 60 * 1000);
                return res.status(401).json({ error: 'Incorrect 4-digit PIN. Ask your admin if you need a reset.' });
            }

            loginAttempts.delete(rateKey);

            const token = generateSessionToken();
            const tokenHash = hashToken(token);
            const sessions = Array.isArray(profile.appTokens) ? profile.appTokens : [];
            sessions.push({
                tokenHash,
                deviceName: String(deviceName || 'Android App').slice(0, 60),
                createdAt: new Date(),
                lastUsedAt: new Date()
            });
            profile.appTokens = sessions.slice(-MAX_SESSIONS_PER_USER);
            await profile.save();

            const [user, activeGoals] = await Promise.all([
                buildUserPayload(profile),
                getActiveGoalsProgress(profile.userId, getLagosDateString())
            ]);

            res.json({ success: true, token, user, activeGoals });
        } catch (e) {
            console.error('POST /api/user/login error:', e);
            res.status(500).json({ error: e.message });
        }
    });

    // ── PUBLIC: REGISTER (BRAND-NEW WRITER SIGNUP IN-APP) ───────────────────
    router.post('/api/user/register', async (req, res) => {
        try {
            const { phone, name, pin, deviceName } = req.body || {};
            const { digits, candidates } = normalizePhoneLookup(phone);
            const cleanName = String(name || '').trim();
            const cleanPin = String(pin || '').trim();

            if (!digits || digits.length < 7 || digits.length > 15) {
                return res.status(400).json({ error: 'Enter a valid phone number with country code (7–15 digits, e.g. 2348012345678).' });
            }
            if (cleanName.length < 2 || cleanName.length > 40) {
                return res.status(400).json({ error: 'Display name must be between 2 and 40 characters.' });
            }
            if (!/^\d{4}$/.test(cleanPin)) {
                return res.status(400).json({ error: 'Choose a 4-digit numeric PIN.' });
            }

            const ip = getClientIp(req);
            const rate = checkRateBucket(registerAttempts, ip, 5, 60 * 60 * 1000);
            if (!rate.allowed) {
                return res.status(429).json({ error: 'Too many signups from this network. Please try again later.' });
            }

            const existing = await resolveProfileByIdentifier(phone, appState);
            if (existing) {
                return res.status(409).json({
                    error: 'An account already exists for this phone number! Please switch to Sign In and enter your 4-digit PIN (ask admin if you need your PIN).'
                });
            }

            recordRateHit(registerAttempts, ip, 60 * 60 * 1000);

            const normalizedDigits = /^0\d{10}$/.test(digits) ? ('234' + digits.slice(1)) : digits;
            const token = generateSessionToken();
            const tokenHash = hashToken(token);
            const newUserId = `${normalizedDigits}@s.whatsapp.net`;

            const profile = await UserProfile.create({
                userId: newUserId,
                phoneNumber: normalizedDigits,
                name: cleanName,
                webPin: cleanPin,
                source: 'app',
                currentStreak: 0,
                bestStreak: 0,
                totalWordsAllTime: 0,
                activityLog: '0'.repeat(35),
                appTokens: [{
                    tokenHash,
                    deviceName: String(deviceName || 'Android App').slice(0, 60),
                    createdAt: new Date(),
                    lastUsedAt: new Date()
                }]
            });

            if (appState.pushActivity) {
                appState.pushActivity('signup', `${cleanName} joined via Writer App`, '📱');
            }

            const user = await buildUserPayload(profile);
            res.status(201).json({ success: true, token, user, activeGoals: [] });
        } catch (e) {
            console.error('POST /api/user/register error:', e);
            res.status(500).json({ error: e.message });
        }
    });

    // ── AUTH: LOGOUT ────────────────────────────────────────────────────────
    router.post('/api/user/logout', requireUser, async (req, res) => {
        try {
            const { fcmToken } = req.body || {};
            const pullUpdate = { appTokens: { tokenHash: req.tokenHash } };
            if (fcmToken && typeof fcmToken === 'string') {
                pullUpdate.fcmTokens = fcmToken.trim();
            }
            await UserProfile.updateOne({ _id: req.userProfile._id }, { $pull: pullUpdate });
            res.json({ success: true });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // ── AUTH: CHANGE 4-DIGIT PIN ────────────────────────────────────────────
    router.post('/api/user/pin/change', requireUser, async (req, res) => {
        try {
            const { currentPin, newPin } = req.body || {};
            const cur = String(currentPin || '').trim();
            const nextPin = String(newPin || '').trim();
            if (!/^\d{4}$/.test(nextPin)) {
                return res.status(400).json({ error: 'New PIN must be exactly 4 digits.' });
            }
            if (String(req.userProfile.webPin || '').trim() !== cur) {
                return res.status(401).json({ error: 'Current PIN is incorrect.' });
            }
            req.userProfile.webPin = nextPin;
            // Keep only the current session active after PIN change
            req.userProfile.appTokens = (req.userProfile.appTokens || []).filter(t => t.tokenHash === req.tokenHash);
            await req.userProfile.save();
            res.json({ success: true });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // ── AUTH: FULL WRITER SNAPSHOT (/api/user/me) ───────────────────────────
    router.get('/api/user/me', requireUser, async (req, res) => {
        try {
            const todayStr = getLagosDateString();
            const [user, activeGoals, recentSprints, todayWordAgg, todayActiveUsers] = await Promise.all([
                buildUserPayload(req.userProfile),
                getActiveGoalsProgress(req.userId, todayStr),
                SprintRecord.find({ 'participants.userId': req.userId }).sort({ timestamp: -1 }).limit(10),
                DailyStats.aggregate([
                    { $match: { date: todayStr } },
                    { $group: { _id: null, total: { $sum: '$words' } } }
                ]),
                DailyStats.distinct('userId', { date: todayStr })
            ]);

            const formattedSprints = recentSprints.map(sr => {
                const p = sr.participants.find(x => x.userId === req.userId);
                return {
                    id: sr._id,
                    date: sr.timestamp,
                    duration: sr.duration,
                    words: p?.words || 0,
                    wpm: p?.wpm || 0,
                    isSolo: sr.groupId === 'App_Solo'
                };
            });

            res.json({
                user,
                activeGoals,
                recentSprints: formattedSprints,
                todayPulse: {
                    words: todayWordAgg[0]?.total || 0,
                    writers: todayActiveUsers.length
                },
                allBadges: BADGE_DEFS
            });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // ── AUTH: EDIT PROFILE (NAME, BIO, AVATAR, NOTIFICATION PREFS) ──────────
    router.patch('/api/user/profile', requireUser, async (req, res) => {
        try {
            const { name, bio, avatar, notificationPrefs } = req.body || {};
            const profile = req.userProfile;

            if (name !== undefined) {
                const cleanName = String(name).trim();
                if (cleanName.length < 2 || cleanName.length > 40) {
                    return res.status(400).json({ error: 'Display name must be between 2 and 40 characters.' });
                }
                profile.name = cleanName;
                await Promise.all([
                    DailyStats.updateMany({ userId: profile.userId }, { name: cleanName }),
                    PersonalGoal.updateMany({ userId: profile.userId }, { name: cleanName })
                ]);
            }

            if (bio !== undefined) {
                profile.bio = String(bio || '').trim().slice(0, 160);
            }

            if (avatar !== undefined) {
                if (avatar === null || avatar === '') {
                    profile.avatar = null;
                } else if (typeof avatar === 'string') {
                    if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(avatar)) {
                        return res.status(400).json({ error: 'Avatar must be a base64 JPEG, PNG, or WebP Data URI.' });
                    }
                    if (avatar.length > MAX_AVATAR_LENGTH) {
                        return res.status(400).json({ error: 'Avatar image is too large. Compress to under 70 KB (e.g. 160x160 JPEG/WebP).' });
                    }
                    profile.avatar = avatar;
                } else {
                    return res.status(400).json({ error: 'Invalid avatar format.' });
                }
            }

            if (notificationPrefs && typeof notificationPrefs === 'object') {
                profile.notificationPrefs = {
                    streakReminders: notificationPrefs.streakReminders !== undefined
                        ? !!notificationPrefs.streakReminders
                        : (profile.notificationPrefs?.streakReminders !== false),
                    broadcasts: notificationPrefs.broadcasts !== undefined
                        ? !!notificationPrefs.broadcasts
                        : (profile.notificationPrefs?.broadcasts !== false),
                    goalMilestones: notificationPrefs.goalMilestones !== undefined
                        ? !!notificationPrefs.goalMilestones
                        : (profile.notificationPrefs?.goalMilestones !== false),
                    reminderTime: typeof notificationPrefs.reminderTime === 'string' && /^\d{2}:\d{2}$/.test(notificationPrefs.reminderTime)
                        ? notificationPrefs.reminderTime
                        : (profile.notificationPrefs?.reminderTime || '20:00')
                };
            }

            await profile.save();
            const user = await buildUserPayload(profile);
            res.json({ success: true, user });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // ── AUTH: LOG WORDS ─────────────────────────────────────────────────────
    router.post('/api/user/log', requireUser, async (req, res) => {
        try {
            const count = parseInt(req.body?.words, 10);
            if (isNaN(count) || count <= 0 || count > 50000) {
                return res.status(400).json({ error: 'Word count must be between 1 and 50,000.' });
            }

            const result = await applyWordLog(req.userProfile, count, 'App_Log');
            const user = await buildUserPayload(req.userProfile);

            if (appState.pushActivity) {
                appState.pushActivity('log', `${user.name} logged ${count.toLocaleString()} words (App)`, '📱');
            }

            res.json({
                success: true,
                loggedWords: count,
                rankUp: result.rankUp,
                newBadges: result.newBadges,
                goalMessages: result.goalMessages,
                user,
                activeGoals: result.activeGoals
            });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // ── AUTH: COMPLETE SOLO SPRINT / POMODORO ───────────────────────────────
    router.post('/api/user/sprint/complete', requireUser, async (req, res) => {
        try {
            const words = parseInt(req.body?.words, 10);
            const durationMinutes = parseInt(req.body?.durationMinutes, 10);

            if (isNaN(words) || words < 0 || words > 50000) {
                return res.status(400).json({ error: 'Words must be between 0 and 50,000.' });
            }
            if (isNaN(durationMinutes) || durationMinutes < 1 || durationMinutes > 240) {
                return res.status(400).json({ error: 'Duration must be between 1 and 240 minutes.' });
            }

            const wpm = Math.round(words / durationMinutes);
            if (wpm > 250 && words > 1000) {
                return res.status(400).json({ error: `Word count looks unusually high (${wpm} WPM). Please double-check your entry.` });
            }

            const profile = req.userProfile;
            let isNewBest = false;
            let rankUp = null;
            let newBadges = [];
            let goalMessages = [];
            let activeGoals = [];

            if (words > 0) {
                profile.sprintCount = (profile.sprintCount || 0) + 1;
                profile.totalSprintWords = (profile.totalSprintWords || 0) + words;
                if (words > (profile.bestSprintWords || 0)) {
                    profile.bestSprintWords = words;
                    profile.bestSprintWpm = wpm;
                    isNewBest = true;
                }

                const extraBadges = words >= 500 ? ['sprint_500'] : [];
                const logRes = await applyWordLog(profile, words, 'App_Solo', extraBadges);
                rankUp = logRes.rankUp;
                newBadges = logRes.newBadges;
                goalMessages = logRes.goalMessages;
                activeGoals = logRes.activeGoals;

                await SprintRecord.create({
                    groupId: 'App_Solo',
                    duration: durationMinutes,
                    participants: [{
                        userId: profile.userId,
                        name: profile.name || profile.userId.split('@')[0],
                        words,
                        wpm
                    }]
                });

                if (appState.pushActivity) {
                    appState.pushActivity('sprint', `${profile.name} finished ${durationMinutes}m solo sprint (${words.toLocaleString()}w)`, '⏱️');
                }
            } else {
                activeGoals = await getActiveGoalsProgress(profile.userId, getLagosDateString());
            }

            const user = await buildUserPayload(profile);
            res.json({
                success: true,
                words,
                durationMinutes,
                wpm,
                isNewBest,
                rankUp,
                newBadges,
                goalMessages,
                user,
                activeGoals
            });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // ── AUTH: USE STREAK FREEZE MANUALLY ────────────────────────────────────
    router.post('/api/user/streak/freeze', requireUser, async (req, res) => {
        try {
            const profile = req.userProfile;
            const todayStr = getLagosDateString();
            if ((profile.currentStreak || 0) <= 0) {
                return res.status(400).json({ error: 'You do not have an active streak to freeze right now.' });
            }
            if (profile.lastActiveDate === todayStr) {
                return res.status(400).json({ error: 'Your streak is already safe for today!' });
            }

            const freeze = await StreakFreeze.findOne({ userId: profile.userId });
            if (!freeze || freeze.freezesAvailable <= 0) {
                return res.status(400).json({ error: 'You have no streak freezes available. Earn one every 7-day streak milestone!' });
            }

            freeze.freezesAvailable -= 1;
            await freeze.save();

            profile.lastActiveDate = todayStr;
            await profile.save();

            res.json({
                success: true,
                freezesAvailable: freeze.freezesAvailable,
                currentStreak: profile.currentStreak,
                message: `Streak freeze applied! Your ${profile.currentStreak}-day streak is protected for today.`
            });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // ── AUTH: GOALS (GET / CREATE / DELETE) ─────────────────────────────────
    router.get('/api/user/goals', requireUser, async (req, res) => {
        try {
            const todayStr = getLagosDateString();
            const [active, completedDocs] = await Promise.all([
                getActiveGoalsProgress(req.userId, todayStr),
                PersonalGoal.find({ userId: req.userId, isActive: false, completedAt: { $ne: null } })
                    .sort({ completedAt: -1 })
                    .limit(10)
            ]);

            const completed = completedDocs.map(g => ({
                id: g._id,
                type: g.type || 'open',
                target: g.target,
                current: g.current,
                startDate: g.startDate,
                completedAt: g.completedAt,
                duration: g.completedAt ? getDurationString(g.startedAt, g.completedAt) : null
            }));

            res.json({ active, completed });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    router.post('/api/user/goals', requireUser, async (req, res) => {
        try {
            const type = String(req.body?.type || 'day').toLowerCase();
            const target = parseInt(req.body?.target, 10);

            if (!['day', 'week', 'month', 'open'].includes(type)) {
                return res.status(400).json({ error: "Goal type must be 'day', 'week', 'month', or 'open'." });
            }
            if (isNaN(target) || target < 10 || target > 10000000) {
                return res.status(400).json({ error: 'Goal target must be between 10 and 10,000,000 words.' });
            }

            // Deactivate any previous active goal of the same type
            await PersonalGoal.updateMany({ userId: req.userId, type, isActive: true }, { isActive: false });

            const todayStr = getLagosDateString();
            const created = await PersonalGoal.create({
                userId: req.userId,
                name: req.userProfile.name || req.userId.split('@')[0],
                type,
                target,
                current: 0,
                isActive: true,
                milestone50Hit: false,
                startDate: todayStr,
                startedAt: new Date()
            });

            const activeGoals = await getActiveGoalsProgress(req.userId, todayStr);
            res.status(201).json({ success: true, goalId: created._id, activeGoals });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    router.delete('/api/user/goals/:goalId', requireUser, async (req, res) => {
        try {
            const deleted = await PersonalGoal.findOneAndUpdate(
                { _id: req.params.goalId, userId: req.userId },
                { isActive: false },
                { new: true }
            );
            if (!deleted) {
                return res.status(404).json({ error: 'Goal not found.' });
            }
            const activeGoals = await getActiveGoalsProgress(req.userId, getLagosDateString());
            res.json({ success: true, activeGoals });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // ── AUTH: LEADERBOARDS ──────────────────────────────────────────────────
    router.get('/api/user/leaderboards', requireUser, async (req, res) => {
        try {
            const period = String(req.query.period || 'daily').toLowerCase();
            const todayStr = getLagosDateString();
            const yesterdayStr = getLagosDateString(Date.now() - 86400000);
            const weekDates = getCurrentLagosWeekDates();
            const monthPrefix = getCurrentLagosMonthPrefix();
            const yearPrefix = todayStr.slice(0, 4);

            let matchStage = {};
            let label = "Today's Top Writers";

            if (period === 'daily') {
                matchStage = { date: todayStr };
                label = "Today's Top Writers";
            } else if (period === 'yesterday') {
                matchStage = { date: yesterdayStr };
                label = "Yesterday's Top Writers";
            } else if (period === 'weekly') {
                matchStage = { date: { $in: weekDates } };
                label = "This Week's Top Writers";
            } else if (period === 'monthly') {
                matchStage = { date: { $regex: '^' + monthPrefix } };
                label = "This Month's Top Writers";
            } else if (period === 'yearly') {
                matchStage = { date: { $regex: '^' + yearPrefix } };
                label = `${yearPrefix} Top Writers`;
            } else {
                matchStage = {};
                label = 'Hall of Fame (All-Time)';
            }

            const ranked = await DailyStats.aggregate([
                ...(Object.keys(matchStage).length ? [{ $match: matchStage }] : []),
                { $group: { _id: '$userId', total: { $sum: '$words' }, name: { $last: '$name' } } },
                { $sort: { total: -1 } }
            ]);

            const topSlice = ranked.slice(0, 25);
            const topIds = topSlice.map(r => r._id);
            const profiles = await UserProfile.find(
                { userId: { $in: topIds } },
                'userId name avatar totalWordsAllTime currentStreak'
            );
            const pMap = new Map(profiles.map(p => [p.userId, p]));

            const top = topSlice.map((row, idx) => {
                const prof = pMap.get(row._id);
                return {
                    rank: idx + 1,
                    name: prof?.name || row.name || row._id.split('@')[0],
                    avatar: prof?.avatar || null,
                    words: row.total,
                    writerRank: getRank(prof?.totalWordsAllTime || row.total),
                    streak: prof?.currentStreak || 0,
                    isMe: row._id === req.userId
                };
            });

            const myIdx = ranked.findIndex(r => r._id === req.userId);
            const myEntry = myIdx >= 0 ? { rank: myIdx + 1, words: ranked[myIdx].total } : null;

            res.json({ period, label, top, myEntry, totalRanked: ranked.length });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // ── AUTH: HISTORY & PERSONAL REPORT ─────────────────────────────────────
    router.get('/api/user/history', requireUser, async (req, res) => {
        try {
            const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 7), 90);
            const since = new Date();
            since.setDate(since.getDate() - days);

            const [wordsByDayAgg, recentSprints] = await Promise.all([
                DailyStats.aggregate([
                    { $match: { userId: req.userId, timestamp: { $gte: since } } },
                    { $group: { _id: '$date', words: { $sum: '$words' } } },
                    { $sort: { _id: 1 } }
                ]),
                SprintRecord.find({ 'participants.userId': req.userId }).sort({ timestamp: -1 }).limit(20)
            ]);

            const wordsByDay = wordsByDayAgg.map(d => ({ date: d._id, words: d.words }));
            const totalWindow = wordsByDay.reduce((s, d) => s + d.words, 0);
            const activeDays = wordsByDay.filter(d => d.words > 0).length;
            const bestDay = wordsByDay.reduce((best, d) => (!best || d.words > best.words ? d : best), null);

            res.json({
                days,
                wordsByDay,
                summary: {
                    totalWords: totalWindow,
                    activeDays,
                    avgPerActiveDay: activeDays > 0 ? Math.round(totalWindow / activeDays) : 0,
                    bestDay
                },
                recentSprints: recentSprints.map(sr => {
                    const p = sr.participants.find(x => x.userId === req.userId);
                    return {
                        id: sr._id,
                        date: sr.timestamp,
                        duration: sr.duration,
                        words: p?.words || 0,
                        wpm: p?.wpm || 0,
                        isSolo: sr.groupId === 'App_Solo'
                    };
                })
            });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // ── AUTH: PERSONAL WRAPPED DATA ─────────────────────────────────────────
    router.get('/api/user/wrapped', requireUser, async (req, res) => {
        try {
            const targetYear = req.query.year || null;
            const data = await calculateUserWrapped(req.userId, targetYear);
            if (!data) return res.status(404).json({ error: 'Wrapped data not available yet.' });
            res.json(data);
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // ── AUTH: SEND FEEDBACK (FLOWS INTO ADMIN FEEDBACK INBOX) ───────────────
    router.post('/api/user/feedback', requireUser, async (req, res) => {
        try {
            const message = String(req.body?.message || '').trim();
            if (message.length < 3 || message.length > 2000) {
                return res.status(400).json({ error: 'Feedback must be between 3 and 2,000 characters.' });
            }

            const doc = await Feedback.create({
                userId: req.userId,
                name: req.userProfile.name || req.userId.split('@')[0],
                groupId: 'Writer_App',
                message,
                isRead: false,
                timestamp: new Date()
            });

            if (appState.pushActivity) {
                appState.pushActivity('feedback', `App feedback from ${req.userProfile.name}`, '💬');
            }

            res.status(201).json({ success: true, id: doc._id });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // ── AUTH: ANNOUNCEMENTS FEED (ADMIN BROADCASTS HISTORY) ─────────────────
    router.get('/api/user/announcements', requireUser, async (req, res) => {
        try {
            const items = await Announcement.find({}).sort({ createdAt: -1 }).limit(30);
            res.json({
                items: items.map(a => ({
                    id: a._id,
                    title: a.title,
                    message: a.message,
                    hasImage: !!a.hasImage,
                    source: a.source,
                    createdAt: a.createdAt
                }))
            });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    // ── AUTH: REGISTER / REMOVE FCM PUSH TOKEN ──────────────────────────────
    router.post('/api/user/push-token', requireUser, async (req, res) => {
        try {
            const fcmToken = String(req.body?.fcmToken || '').trim();
            if (fcmToken.length < 20 || fcmToken.length > 512) {
                return res.status(400).json({ error: 'Invalid FCM token.' });
            }

            // Ensure token is uniquely owned by this user (in case another user logged in on the same phone)
            await UserProfile.updateMany(
                { _id: { $ne: req.userProfile._id }, fcmTokens: fcmToken },
                { $pull: { fcmTokens: fcmToken } }
            ).catch(() => {});

            const existing = (req.userProfile.fcmTokens || []).filter(t => t !== fcmToken);
            existing.push(fcmToken);
            req.userProfile.fcmTokens = existing.slice(-MAX_FCM_TOKENS_PER_USER);
            await req.userProfile.save();

            res.json({ success: true, fcmEnabled: isFcmConfigured() });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    router.delete('/api/user/push-token', requireUser, async (req, res) => {
        try {
            const fcmToken = String(req.body?.fcmToken || '').trim();
            if (fcmToken) {
                await UserProfile.updateOne({ _id: req.userProfile._id }, { $pull: { fcmTokens: fcmToken } });
            }
            res.json({ success: true });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });

    return router;
};
