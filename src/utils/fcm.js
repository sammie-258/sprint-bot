const crypto = require('crypto');

// Zero-dependency Firebase Cloud Messaging (FCM HTTP v1) helper for Node 22+
// Keeps Render heap footprint near 0 MB (no firebase-admin / gRPC overhead).
// Configure by setting FIREBASE_SERVICE_ACCOUNT_JSON (raw JSON or base64-encoded JSON)
// in Render environment variables.

let cachedServiceAccount = null;
let parsedAttempted = false;
let cachedAccessToken = null;
let cachedAccessTokenExp = 0;

function loadServiceAccount() {
    if (parsedAttempted) return cachedServiceAccount;
    parsedAttempted = true;

    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON || process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
    if (!raw || !raw.trim()) {
        console.log('ℹ️ FCM push notifications disabled (FIREBASE_SERVICE_ACCOUNT_JSON not set).');
        return null;
    }

    try {
        let jsonStr = raw.trim();
        if (!jsonStr.startsWith('{')) {
            jsonStr = Buffer.from(jsonStr, 'base64').toString('utf8');
        }
        const sa = JSON.parse(jsonStr);
        if (!sa.project_id || !sa.client_email || !sa.private_key) {
            console.error('⚠️ FCM service account JSON is missing project_id, client_email, or private_key.');
            return null;
        }
        sa.private_key = sa.private_key.replace(/\\n/g, '\n');
        cachedServiceAccount = sa;
        console.log(`🔔 FCM HTTP v1 push notifications enabled for Firebase project: ${sa.project_id}`);
        return sa;
    } catch (e) {
        console.error('⚠️ Failed to parse FIREBASE_SERVICE_ACCOUNT_JSON:', e.message);
        return null;
    }
}

function isFcmConfigured() {
    return !!loadServiceAccount();
}

function base64UrlEncode(input) {
    return Buffer.from(input)
        .toString('base64')
        .replace(/=/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_');
}

async function getAccessToken() {
    const sa = loadServiceAccount();
    if (!sa) return null;

    const now = Math.floor(Date.now() / 1000);
    if (cachedAccessToken && now < cachedAccessTokenExp - 60) {
        return cachedAccessToken;
    }

    const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const payload = base64UrlEncode(JSON.stringify({
        iss: sa.client_email,
        sub: sa.client_email,
        aud: 'https://oauth2.googleapis.com/token',
        iat: now,
        exp: now + 3600,
        scope: 'https://www.googleapis.com/auth/firebase.messaging'
    }));

    const signingInput = `${header}.${payload}`;
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(signingInput);
    signer.end();
    const signature = signer
        .sign(sa.private_key, 'base64')
        .replace(/=/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_');

    const assertion = `${signingInput}.${signature}`;

    const resp = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion
        }),
        signal: AbortSignal.timeout(10000)
    });

    if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        throw new Error(`Google OAuth token request failed (${resp.status}): ${text}`);
    }

    const data = await resp.json();
    cachedAccessToken = data.access_token;
    cachedAccessTokenExp = now + (data.expires_in || 3600);
    return cachedAccessToken;
}

function stringifyData(data = {}) {
    const out = {};
    for (const [k, v] of Object.entries(data || {})) {
        if (v !== undefined && v !== null) out[String(k)] = String(v);
    }
    return out;
}

async function sendSinglePush(projectId, accessToken, token, { title, body, data = {}, channelId = 'sprint_bot_general' }) {
    const url = `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;
    const payload = {
        message: {
            token,
            notification: {
                title: String(title || 'Sprint Bot').slice(0, 120),
                body: String(body || '').slice(0, 500)
            },
            data: stringifyData(data),
            android: {
                priority: 'high',
                notification: {
                    channel_id: channelId,
                    sound: 'default'
                }
            }
        }
    };

    const resp = await fetch(url, {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000)
    });

    if (resp.ok) return { ok: true };

    let errJson = null;
    try { errJson = await resp.json(); } catch (_) {}
    const status = errJson?.error?.status || '';
    const fcmCode = errJson?.error?.details?.find(d => d.errorCode)?.errorCode || '';
    const isInvalidToken = resp.status === 404
        || fcmCode === 'UNREGISTERED'
        || fcmCode === 'INVALID_ARGUMENT'
        || status === 'NOT_FOUND';

    return { ok: false, invalid: isInvalidToken, error: errJson?.error?.message || `HTTP ${resp.status}` };
}

async function sendPushToTokens(tokens, notification) {
    const sa = loadServiceAccount();
    if (!sa || !Array.isArray(tokens) || tokens.length === 0) {
        return { sent: 0, failed: 0, invalidTokens: [] };
    }

    const uniqueTokens = [...new Set(tokens.filter(t => typeof t === 'string' && t.trim().length > 10))];
    if (uniqueTokens.length === 0) return { sent: 0, failed: 0, invalidTokens: [] };

    let accessToken;
    try {
        accessToken = await getAccessToken();
    } catch (e) {
        console.error('⚠️ FCM auth error:', e.message);
        return { sent: 0, failed: uniqueTokens.length, invalidTokens: [] };
    }

    let sent = 0;
    let failed = 0;
    const invalidTokens = [];
    const BATCH_SIZE = 10;

    for (let i = 0; i < uniqueTokens.length; i += BATCH_SIZE) {
        const batch = uniqueTokens.slice(i, i + BATCH_SIZE);
        const results = await Promise.all(
            batch.map(async (tok) => {
                try {
                    const res = await sendSinglePush(sa.project_id, accessToken, tok, notification);
                    return { tok, ...res };
                } catch (e) {
                    return { tok, ok: false, invalid: false, error: e.message };
                }
            })
        );
        for (const r of results) {
            if (r.ok) sent++;
            else {
                failed++;
                if (r.invalid) invalidTokens.push(r.tok);
            }
        }
    }

    return { sent, failed, invalidTokens };
}

async function sendPushToUser(userId, notification, prefKey = null) {
    if (!isFcmConfigured() || !userId) return { sent: 0 };
    const UserProfile = require('../models/UserProfile');
    try {
        const profile = await UserProfile.findOne({ userId }, 'fcmTokens notificationPrefs isArchived');
        if (!profile || profile.isArchived || !profile.fcmTokens?.length) return { sent: 0 };
        if (prefKey && profile.notificationPrefs && profile.notificationPrefs[prefKey] === false) {
            return { sent: 0, skipped: true };
        }
        const res = await sendPushToTokens(profile.fcmTokens, notification);
        if (res.invalidTokens.length > 0) {
            await UserProfile.updateOne(
                { userId },
                { $pull: { fcmTokens: { $in: res.invalidTokens } } }
            ).catch(() => {});
        }
        return res;
    } catch (e) {
        console.error(`⚠️ sendPushToUser failed for ${userId}:`, e.message);
        return { sent: 0 };
    }
}

async function sendBroadcastPush(notification) {
    if (!isFcmConfigured()) return { sent: 0 };
    const UserProfile = require('../models/UserProfile');
    const Blacklist = require('../models/Blacklist');
    try {
        const bannedDocs = await Blacklist.find({
            $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }]
        }, 'userId');
        const bannedIds = bannedDocs.map(b => b.userId);

        const users = await UserProfile.find({
            'fcmTokens.0': { $exists: true },
            isArchived: { $ne: true },
            'notificationPrefs.broadcasts': { $ne: false },
            userId: { $nin: bannedIds }
        }, 'userId fcmTokens');

        const allTokens = [];
        for (const u of users) {
            if (Array.isArray(u.fcmTokens)) allTokens.push(...u.fcmTokens);
        }

        if (!allTokens.length) return { sent: 0 };
        const res = await sendPushToTokens(allTokens, {
            ...notification,
            channelId: notification.channelId || 'sprint_bot_broadcasts'
        });

        if (res.invalidTokens.length > 0) {
            await UserProfile.updateMany(
                { fcmTokens: { $in: res.invalidTokens } },
                { $pull: { fcmTokens: { $in: res.invalidTokens } } }
            ).catch(() => {});
        }
        console.log(`🔔 Broadcast FCM push sent to ${res.sent} device(s) (${res.failed} failed).`);
        return res;
    } catch (e) {
        console.error('⚠️ sendBroadcastPush error:', e.message);
        return { sent: 0 };
    }
}

module.exports = {
    isFcmConfigured,
    sendPushToTokens,
    sendPushToUser,
    sendBroadcastPush
};
