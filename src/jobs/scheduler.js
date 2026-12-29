const cron = require('node-cron');
const GroupMeta = require('../models/GroupMeta');
const ScheduledSprint = require('../models/ScheduledSprint');
const ScheduledBroadcast = require('../models/ScheduledBroadcast');
const DailyStats = require('../models/DailyStats');
const UserProfile = require('../models/UserProfile');
const WeeklyChallenge = require('../models/WeeklyChallenge');
const StreakFreeze = require('../models/StreakFreeze');
const BotState = require('../models/BotState');
const Announcement = require('../models/Announcement');
const { getRank, getMaxFreezes, getLagosDateString, getLagosMonthName } = require('../utils/helpers');
const { sendPushToUser, sendBroadcastPush } = require('../utils/fcm');

module.exports = function(appState) {
    const { getTodayDateGMT1, awardBadge, startSprintSession, TIMEZONE, pushActivity } = appState;

    // Helper for Lagos time (UTC+1 Date instance)
    const getLagosDate = () => new Date(Date.now() + 3600000);

    let isMinutelyRunning = false;

    // ==========================================
    // 1. MINUTELY CHECKER (Sprints & Broadcasts)
    // ==========================================
    cron.schedule('* * * * *', async () => {
        if (!appState.isConnected || !appState.sock || isMinutelyRunning) return;
        isMinutelyRunning = true;
        
        // --- Scheduled Sprints & Pomodoros ---
        try {
            const dueSprints = await ScheduledSprint.find({ startTime: { $lte: new Date() }, status: { $ne: 'failed' } });
            for (const sprint of dueSprints) {
                try {
                    if (sprint.isPomodoro) {
                        const busy = (appState.activeSprints && appState.activeSprints[sprint.groupId])
                            || (appState.activePomodoros && appState.activePomodoros[sprint.groupId]);
                        if (busy) {
                            sprint.retryCount = (sprint.retryCount || 0) + 1;
                            if (sprint.retryCount >= 5) sprint.status = 'failed';
                            await sprint.save();
                            continue;
                        }
                        const sprintTime = sprint.duration || 25;
                        const breakTime  = sprint.breakTime || 5;
                        const rounds     = sprint.rounds || 4;
                        if (appState.activePomodoros) {
                            appState.activePomodoros[sprint.groupId] = {
                                sprintTime, breakTime, roundsLeft: rounds, totalRounds: rounds, lastParticipants: []
                            };
                        }
                        const creatorTag = sprint.createdBy ? `\n(Scheduled by @${sprint.createdBy.split('@')[0]})` : '';
                        await appState.sock.sendMessage(sprint.groupId, {
                            text: `🍅 *SCHEDULED POMODORO STARTED!*\n\n🔄 Rounds: ${rounds}\n🏃 Sprint: ${sprintTime}m\n☕ Break: ${breakTime}m${creatorTag}\n\n*Round 1/${rounds} starting NOW!*`,
                            mentions: sprint.createdBy ? [sprint.createdBy] : []
                        });
                        const started = await startSprintSession(sprint.groupId, sprintTime);
                        if (started) {
                            await ScheduledSprint.deleteOne({ _id: sprint._id });
                        } else {
                            if (appState.activePomodoros) delete appState.activePomodoros[sprint.groupId];
                            sprint.retryCount = (sprint.retryCount || 0) + 1;
                            if (sprint.retryCount >= 5) sprint.status = 'failed';
                            await sprint.save();
                        }
                    } else {
                        const started = await startSprintSession(sprint.groupId, sprint.duration);
                        if (started) {
                            await appState.sock.sendMessage(sprint.groupId, { 
                                text: `(Scheduled by @${sprint.createdBy.split('@')[0]})`, 
                                mentions: [sprint.createdBy] 
                            });
                            await ScheduledSprint.deleteOne({ _id: sprint._id });
                        } else {
                            sprint.retryCount = (sprint.retryCount || 0) + 1;
                            if (sprint.retryCount >= 5) sprint.status = 'failed';
                            await sprint.save();
                        }
                    }
                } catch (e) {
                    sprint.retryCount = (sprint.retryCount || 0) + 1;
                    if (sprint.retryCount >= 5) sprint.status = 'failed';
                    await sprint.save();
                }
            }
        } catch (e) { console.error("Sprint scheduler error:", e); }

        // --- Scheduled Broadcasts ---
        try {
            const dueBroadcasts = await ScheduledBroadcast.find({ sent: false, sendAt: { $lte: new Date() }, status: { $ne: 'failed' } });
            for (const broadcast of dueBroadcasts) {
                try {
                    const groups = await appState.sock.groupFetchAllParticipating();
                    let targetGids = (broadcast.targetGroups && broadcast.targetGroups.length > 0)
                        ? broadcast.targetGroups
                        : Object.keys(groups);
                    console.log(`📢 Sending scheduled broadcast to ${targetGids.length} groups...`);
                    
                    for (const gid of targetGids) {
                        try {
                            let mentions = [];
                            if (broadcast.tagAll) {
                                try {
                                    const meta = await appState.sock.groupMetadata(gid);
                                    if (meta && meta.participants) {
                                        mentions = meta.participants.map(p => p.id);
                                    }
                                } catch (e) {}
                            }

                            let textToSend = broadcast.message || "";
                            if (broadcast.tagAll && !/@all|@everyone/i.test(textToSend)) {
                                textToSend = `📢 @all\n\n${textToSend}`.trim();
                            }

                            if (broadcast.image) {
                                const buffer = Buffer.from(broadcast.image.split(",")[1], 'base64');
                                await appState.sock.sendMessage(gid, { image: buffer, caption: textToSend, mentions });
                            } else {
                                await appState.sock.sendMessage(gid, { text: textToSend, mentions });
                            }
                            await new Promise(r => setTimeout(r, 500));
                        } catch (e) {}
                    }
                    broadcast.sent = true;
                    broadcast.status = 'completed';
                    await broadcast.save();
                    pushActivity('broadcast', 'Scheduled broadcast delivered', '📢');

                    if (!broadcast.targetGroups || broadcast.targetGroups.length === 0) {
                        const cleanBody = String(broadcast.message || 'New announcement from Sprint Bot').replace(/[*_`~]/g, '').trim();
                        Announcement.create({
                            title: '📢 Sprint Bot Announcement',
                            message: broadcast.message || 'Image announcement',
                            hasImage: !!broadcast.image,
                            source: 'scheduled'
                        }).catch(() => {});
                        sendBroadcastPush({
                            title: '📢 Sprint Bot Announcement',
                            body: cleanBody.slice(0, 220),
                            data: { type: 'announcement' },
                            channelId: 'sprint_bot_broadcasts'
                        }).catch(() => {});
                    }
                } catch (e) {
                    broadcast.retryCount = (broadcast.retryCount || 0) + 1;
                    if (broadcast.retryCount >= 5) broadcast.status = 'failed';
                    await broadcast.save();
                }
            }
        } catch (e) { console.error("Broadcast scheduler error:", e); }
        finally {
            isMinutelyRunning = false;
        }
    }, { timezone: TIMEZONE });

    // ==========================================
    // 2. STREAK REMINDERS (17:00 & 23:00)
    // ==========================================
    const runStreakReminder = async (type = 'final') => {
        try {
            const today = getTodayDateGMT1();

            // At risk = Anyone with a streak who hasn't logged words today
            const activeToday = new Set(await DailyStats.distinct("userId", { date: today }));
            const rawAtRiskProfiles = await UserProfile.find({ 
                currentStreak: { $gt: 0 },
                lastActiveDate: { $ne: today }, // Haven't updated streak today
                isInactive: { $ne: true },      // Skip inactive writers
                isArchived: { $ne: true }       // Skip archived writers
            });

            const atRiskProfiles = rawAtRiskProfiles.filter(p => !activeToday.has(p.userId));

            const label = type === 'evening' ? 'Evening Check-in (17:00)' : 'Final Warning (23:00)';
            console.log(`🔥 Streak Reminder [${label}]: ${atRiskProfiles.length} authors at risk...`);
            pushActivity('system', `Running streak reminder [${label}] for ${atRiskProfiles.length} authors`, '🔥');

            if (!atRiskProfiles.length) return;

            // Send FCM push notifications to Writer App users (independent of WhatsApp connection)
            for (const profile of atRiskProfiles) {
                if (profile.fcmTokens && profile.fcmTokens.length > 0) {
                    const pushTitle = type === 'evening'
                        ? `🔥 Protect your ${profile.currentStreak}-day streak!`
                        : `⚠️ 1 Hour Left — Save your ${profile.currentStreak}-day streak!`;
                    const pushBody = type === 'evening'
                        ? `You haven't logged words today yet. Tap to log or start a quick sprint!`
                        : `Less than 1 hour before midnight WAT! Log your words now so your streak doesn't reset.`;
                    sendPushToUser(profile.userId, {
                        title: pushTitle,
                        body: pushBody,
                        data: { type: 'streak_reminder', urgency: type, streak: profile.currentStreak },
                        channelId: 'sprint_bot_streaks'
                    }, 'streakReminders').catch(() => {});
                }
            }

            if (!appState.isConnected || !appState.sock) return;

            // Map each user to their most recent active group
            const atRiskUserIds = atRiskProfiles.map(p => p.userId);
            const recentStats = await DailyStats.aggregate([
                { $match: { userId: { $in: atRiskUserIds } } },
                { $sort: { timestamp: -1 } },
                { $group: {
                    _id: "$userId",
                    groupId: { $first: "$groupId" }
                }}
            ]);

            const userGroupMap = new Map();
            recentStats.forEach(r => {
                if (r.groupId && r.groupId !== "Manual_Correction") {
                    userGroupMap.set(r._id, r.groupId);
                }
            });

            const groupsFromDB = await GroupMeta.find({}, 'groupId');
            const defaultGroup = groupsFromDB[0]?.groupId;

            const groupAtRiskMap = new Map();
            for (const profile of atRiskProfiles) {
                const targetGroup = userGroupMap.get(profile.userId) || defaultGroup;
                if (!targetGroup) continue;
                if (!groupAtRiskMap.has(targetGroup)) {
                    groupAtRiskMap.set(targetGroup, []);
                }
                groupAtRiskMap.get(targetGroup).push(profile);
            }

            let sentCount = 0;
            for (const [gid, profiles] of groupAtRiskMap.entries()) {
                if (!profiles.length) continue;

                const listText = profiles.map(p => `- @${p.userId.split('@')[0]} (${p.currentStreak}-day streak 🔥)`).join('\n');
                const mentions = profiles.map(p => p.userId);

                let txt = '';
                if (type === 'evening') {
                    txt = `🌆 *EVENING WORD CHECK-IN* 🌆\n━━━━━━━━━━━━━━━━\nThe following writers haven't logged words today:\n${listText}\n\nDon't let your streak slip before bedtime! Drop your words with *!log [number]* or jump into a *!sprint* ✍️🔥`;
                } else {
                    txt = `⚠️ *FINAL CALL — 1 HOUR LEFT!* ⚠️\n━━━━━━━━━━━━━━━━\nThe following writers have less than 1 hour to log their words or risk losing their streaks:\n${listText}\n\nType *!log [number]* or start a *!sprint* NOW! ✍️`;
                }

                try {
                    await appState.sock.sendMessage(gid, { text: txt, mentions });
                    sentCount += profiles.length;
                    await new Promise(r => setTimeout(r, 500));
                } catch (e) {
                    console.error(`Error sending streak reminder to group ${gid}:`, e.message);
                }
            }

            pushActivity('system', `Streak reminders [${label}] delivered to ${sentCount} authors`, '📢');
        } catch (e) { console.error("Streak reminder job error:", e); }
    };

    // 5:00 PM (17:00) Evening Nudge
    cron.schedule('0 17 * * *', () => runStreakReminder('evening'), { timezone: TIMEZONE });

    // 11:00 PM (23:00) Final 1-Hour Call
    cron.schedule('0 23 * * *', () => runStreakReminder('final'), { timezone: TIMEZONE });

    // ==========================================
    // 3. MVP ANNOUNCEMENTS (23:55)
    // ==========================================
    cron.schedule('55 23 * * *', async () => {
        if (!appState.isConnected || !appState.sock) return;
        try {
            const lagos = getLagosDate();
            const today = getTodayDateGMT1();
            const dayOfWeek = lagos.getDay(); // 0 = Sunday
            const groupsFromDB = await GroupMeta.find({}, 'groupId');
            const groupIds = groupsFromDB.map(g => g.groupId);

            console.log("🌟 Running Daily MVP Announcements...");

            for (const gid of groupIds) {
                try {
                    const top = await DailyStats.aggregate([
                        { $match: { groupId: gid, date: today } },
                        { $group: { _id: "$userId", total: { $sum: "$words" }, name: { $first: "$name" } } },
                        { $sort: { total: -1 } }, { $limit: 3 }
                    ]);
                    if (!top.length) continue;
                    
                    let txt = `🌟 *DAILY MVP — ${today}*\n━━━━━━━━━━━━━━━━\n👑 @${top[0]._id.split('@')[0]}: *${top[0].total.toLocaleString()} words*\n`;
                    if (top.length > 1) txt += top.slice(1).map((w, i) => `${i === 0 ? '🥈' : '🥉'} @${w._id.split('@')[0]}: ${w.total.toLocaleString()} words`).join('\n');
                    txt += `\n\nKeep writing! See you tomorrow ✍️`;
                    
                    await appState.sock.sendMessage(gid, { text: txt, mentions: top.map(w => w._id) });
                    const mvpProfile = await UserProfile.findOne({ userId: top[0]._id });
                    if (mvpProfile) await awardBadge(mvpProfile, 'daily_first', gid);
                    await new Promise(r => setTimeout(r, 500));
                } catch (e) {}
            }

            // --- WEEKLY (Sundays) ---
            if (dayOfWeek === 0) {
                console.log("🏆 Running Weekly MVP Announcements...");
                const dates = Array.from({ length: 7 }, (_, i) => getLagosDateString(Date.now() - i * 86400000));

                for (const gid of groupIds) {
                    try {
                        const top = await DailyStats.aggregate([
                            { $match: { groupId: gid, date: { $in: dates } } },
                            { $group: { _id: "$userId", total: { $sum: "$words" }, name: { $first: "$name" } } },
                            { $sort: { total: -1 } }, { $limit: 3 }
                        ]);
                        if (!top.length) continue;
                        
                        let txt = `🏆 *WEEKLY MVP*\n━━━━━━━━━━━━━━━━\n👑 @${top[0]._id.split('@')[0]}: *${top[0].total.toLocaleString()} words* this week!\n`;
                        if (top.length > 1) txt += top.slice(1).map((w, i) => `${i === 0 ? '🥈' : '🥉'} @${w._id.split('@')[0]}: ${w.total.toLocaleString()} words`).join('\n');
                        txt += `\n\nOutstanding week! 🚀`;
                        
                        await appState.sock.sendMessage(gid, { text: txt, mentions: top.map(w => w._id) });
                        await new Promise(r => setTimeout(r, 500));
                    } catch (e) {}
                }

                // Resolve expired weekly challenges (check within 15 min buffer to resolve before Monday spawn)
                const expiryCutoff = new Date(Date.now() + 3600000 + 15 * 60 * 1000);
                const expired = await WeeklyChallenge.find({ resolved: false, weekEnd: { $lte: expiryCutoff } });
                for (const wc of expired) {
                    try {
                        if (wc.current < wc.target) {
                            const pct = Math.round((wc.current / wc.target) * 100);
                            await appState.sock.sendMessage(wc.groupId, {
                                text: `😤 *WEEKLY BOSS SURVIVED!*\n━━━━━━━━━━━━━━━━\n👹 Boss needed *${wc.target.toLocaleString()}* words.\nYou reached *${wc.current.toLocaleString()}* (${pct}%).\n\nThe boss returns Monday — STRONGER. 💀`
                            });
                        } else {
                            await appState.sock.sendMessage(wc.groupId, {
                                text: `🎉 *WEEKLY BOSS SLAIN!* 🎉\n━━━━━━━━━━━━━━━━\n⚔️ Target *${wc.target.toLocaleString()}* crushed with *${wc.current.toLocaleString()}* words!\n\nIncredible teamwork this week! 🏆`
                            });
                        }
                    } catch (e) {}
                    wc.resolved = true;
                    await wc.save();
                }
            }

            // --- MONTHLY (Last day of month) ---
            const tomorrow = new Date(Date.now() + 3600000 + 86400000);
            if (tomorrow.getUTCDate() === 1) {
                console.log("🎖️ Running Monthly MVP Announcements...");
                const nowLagos = new Date(Date.now() + 3600000);
                const year = nowLagos.getUTCFullYear(), month = nowLagos.getUTCMonth();
                const daysInMonth = nowLagos.getUTCDate();
                const monthDates = Array.from({ length: daysInMonth }, (_, i) => {
                    const m = String(month + 1).padStart(2, '0');
                    const d = String(i + 1).padStart(2, '0');
                    return `${year}-${m}-${d}`;
                });
                const monthStr   = getLagosMonthName();
                
                for (const gid of groupIds) {
                    try {
                        const top = await DailyStats.aggregate([
                            { $match: { groupId: gid, date: { $in: monthDates } } },
                            { $group: { _id: "$userId", total: { $sum: "$words" }, name: { $first: "$name" } } },
                            { $sort: { total: -1 } }, { $limit: 3 }
                        ]);
                        if (!top.length) continue;
                        let txt = `🎖️ *MONTHLY MVP — ${monthStr}*\n━━━━━━━━━━━━━━━━\n👑 @${top[0]._id.split('@')[0]}: *${top[0].total.toLocaleString()} words*!\n`;
                        if (top.length > 1) txt += top.slice(1).map((w, i) => `${i === 0 ? '🥈' : '🥉'} @${w._id.split('@')[0]}: ${w.total.toLocaleString()} words`).join('\n');
                        txt += `\nOnward to ${new Date(year, month + 1).toLocaleString('en-US', { month: 'long' })}! 📖`;
                        await appState.sock.sendMessage(gid, { text: txt, mentions: top.map(w => w._id) });
                        await new Promise(r => setTimeout(r, 500));
                    } catch (e) {}
                }
            }

            // --- YEARLY (Dec 31) ---
            if (lagos.getDate() === 31 && lagos.getMonth() === 11) {
                console.log("🎊 Running Yearly MVP Announcements...");
                const year = lagos.getFullYear();
                for (const gid of groupIds) {
                    try {
                        const top = await DailyStats.aggregate([
                            { $match: { groupId: gid, timestamp: { $gte: new Date(`${year}-01-01`), $lte: new Date(`${year}-12-31T23:59:59`) } } },
                            { $group: { _id: "$userId", total: { $sum: "$words" }, name: { $first: "$name" } } },
                            { $sort: { total: -1 } }, { $limit: 3 }
                        ]);
                        if (!top.length) continue;
                        let txt = `🎊 *WRITER OF THE YEAR — ${year}*\n━━━━━━━━━━━━━━━━\n👑 @${top[0]._id.split('@')[0]}: *${top[0].total.toLocaleString()} words*!\n`;
                        if (top.length > 1) txt += top.slice(1).map((w, i) => `${i === 0 ? '🥈' : '🥉'} @${w._id.split('@')[0]}: ${w.total.toLocaleString()} words`).join('\n');
                        txt += `\nSee you in ${year + 1}! 🥂✍️`;
                        await appState.sock.sendMessage(gid, { text: txt, mentions: top.map(w => w._id) });
                        await new Promise(r => setTimeout(r, 500));
                    } catch (e) {}
                }
            }
        } catch (e) { console.error("MVP Job error:", e); }
    }, { timezone: TIMEZONE });

    // ==========================================
    // 4. FREEZE PROCESSOR (00:00)
    // ==========================================
    cron.schedule('0 0 * * *', async () => {
        if (!appState.isConnected || !appState.sock) return;
        try {
            const today = getTodayDateGMT1();
            const stateKey = `freeze_processed_${today}`;

            const alreadyProcessed = await BotState.findOne({ key: stateKey });
            if (alreadyProcessed) {
                console.log(`🛡️ Freeze Processor already executed for ${today}. Skipping.`);
                return;
            }

            const lagos = getLagosDate();
            const yesterday = getLagosDateString(Date.now() - 86400000);

            const allProfiles = await UserProfile.find({ currentStreak: { $gt: 0 }, isArchived: { $ne: true } });
            const activeYest  = new Set(await DailyStats.distinct("userId", { date: yesterday }));

            console.log(`🛡️ Freeze Processor: Checking streaks for ${allProfiles.length} users...`);

            for (const profile of allProfiles) {
                try {
                    if (activeYest.has(profile.userId)) {
                        // Wrote yesterday — check if earned a freeze (every 7 days)
                        if (profile.currentStreak % 7 === 0) {
                            const rank = getRank(profile.totalWordsAllTime);
                            const maxFreezes = getMaxFreezes(rank);
                            if (maxFreezes > 0) {
                                let freeze = await StreakFreeze.findOne({ userId: profile.userId });
                                if (!freeze) freeze = await StreakFreeze.create({ userId: profile.userId, freezesAvailable: 0 });
                                if (freeze.freezesAvailable < maxFreezes) {
                                    freeze.freezesAvailable += 1;
                                    freeze.lastEarnedDate = today;
                                    await freeze.save();
                                    sendPushToUser(profile.userId, {
                                        title: '🛡️ Streak Freeze Earned!',
                                        body: `Congrats on your ${profile.currentStreak}-day streak! You now have ${freeze.freezesAvailable}/${maxFreezes} streak freeze(s).`,
                                        data: { type: 'freeze_earned', streak: profile.currentStreak },
                                        channelId: 'sprint_bot_streaks'
                                    }, 'streakReminders').catch(() => {});
                                    try {
                                        const recent = await DailyStats.findOne({ userId: profile.userId }).sort({ timestamp: -1 });
                                        if (recent?.groupId) {
                                            await appState.sock.sendMessage(recent.groupId, {
                                                text: `🛡️ *STREAK FREEZE EARNED!*\n\n@${profile.userId.split('@')[0]} hit a *${profile.currentStreak}-day streak milestone!*\nYou now have *${freeze.freezesAvailable}/${maxFreezes}* freeze${freeze.freezesAvailable !== 1 ? 's' : ''}.\n\nUse *!streak freeze* on a missed day to protect your streak.`,
                                                mentions: [profile.userId]
                                            });
                                        }
                                    } catch (e) {}
                                }
                            }
                        }
                    } else {
                        // Manual freeze check: if they manual-froze or wrote today, lastActiveDate is already yesterday or today
                        if (profile.lastActiveDate === yesterday || profile.lastActiveDate === today) {
                            continue;
                        }

                        // Missed yesterday — auto-burn freeze
                        const freeze = await StreakFreeze.findOne({ userId: profile.userId });
                        if (freeze && freeze.freezesAvailable > 0) {
                            freeze.freezesAvailable -= 1;
                            await freeze.save();
                            profile.lastActiveDate = yesterday; // Protect the streak
                            await profile.save();
                            sendPushToUser(profile.userId, {
                                title: '🛡️ Streak Freeze Auto-Used!',
                                body: `A streak freeze saved your ${profile.currentStreak}-day streak! ${freeze.freezesAvailable} freeze(s) left.`,
                                data: { type: 'freeze_used', streak: profile.currentStreak },
                                channelId: 'sprint_bot_streaks'
                            }, 'streakReminders').catch(() => {});
                            try {
                                const recent = await DailyStats.findOne({ userId: profile.userId }).sort({ timestamp: -1 });
                                if (recent?.groupId) {
                                    await appState.sock.sendMessage(recent.groupId, {
                                        text: `🛡️ *FREEZE AUTO-USED!* \n\n@${profile.userId.split('@')[0]}, a freeze protected your *${profile.currentStreak}-day streak!*\n${freeze.freezesAvailable} freeze${freeze.freezesAvailable !== 1 ? 's' : ''} remaining.`,
                                        mentions: [profile.userId]
                                    });
                                }
                            } catch (e) {}
                        } else {
                            // NO FREEZES LEFT — Streak is broken! Reset to 0
                            profile.currentStreak = 0;
                            await profile.save();
                        }
                    }
                } catch (profileErr) {
                    console.error(`⚠️ Freeze Processor error for user ${profile.userId}:`, profileErr);
                }
            }

            await BotState.create({ key: stateKey, value: true });
        } catch (e) { console.error("Freeze Processor error:", e); }
    }, { timezone: TIMEZONE });

    // ==========================================
    // 5. WEEKLY BOSS SPAWN (Monday 00:01)
    // ==========================================
    cron.schedule('1 0 * * 1', async () => {
        if (!appState.isConnected || !appState.sock) return;
        try {
            const lagos = getLagosDate();
            const groupsFromDB = await GroupMeta.find({}, 'groupId');
            const groupIds = groupsFromDB.map(g => g.groupId);

            console.log("⚔️ Spawning New Weekly Bosses...");

            for (const gid of groupIds) {
                try {
                    const existing = await WeeklyChallenge.findOne({ groupId: gid, resolved: false });
                    if (existing) continue;
                    
                    const lastWeekAgo = new Date(lagos); lastWeekAgo.setDate(lastWeekAgo.getDate() - 7);
                    const lastStat    = await DailyStats.aggregate([{ $match: { groupId: gid, timestamp: { $gte: lastWeekAgo } } }, { $group: { _id: null, total: { $sum: "$words" } } }]);
                    const target      = Math.max(1000, Math.round((lastStat[0]?.total || 0) * 1.1));
                    const weekEnd     = new Date(lagos); weekEnd.setDate(weekEnd.getDate() + 7);
                    
                    await WeeklyChallenge.create({ 
                        groupId: gid, target, current: 0, contributors: {}, 
                        weekStart: new Date(lagos), weekEnd 
                    });
                    
                    await appState.sock.sendMessage(gid, {
                        text: `⚔️ *WEEKLY BOSS SPAWNED!* ⚔️\n━━━━━━━━━━━━━━━━\n👹 This week's target: *${target.toLocaleString()} words*\n📅 You have 7 days to defeat it!\n\nEvery *!log* and sprint counts. Let's go! 🔥`
                    });
                } catch (e) {}
            }
        } catch (e) { console.error("Weekly boss spawn error:", e); }
    }, { timezone: TIMEZONE });

};
