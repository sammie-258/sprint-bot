const mongoose = require('mongoose');

const userProfileSchema = new mongoose.Schema({
    userId: String, name: String,
    currentStreak:     { type: Number, default: 0 },
    bestStreak:        { type: Number, default: 0 },
    lastActiveDate:    String,
    totalWordsAllTime: { type: Number, default: 0 },
    joinedAt:          { type: Date,   default: Date.now },
    badges:            { type: [String], default: [] },
    activityLog:       { type: String,   default: '0'.repeat(35) },
    bestSprintWords:   { type: Number,   default: 0 },
    bestSprintWpm:     { type: Number,   default: 0 },
    sprintCount:       { type: Number,   default: 0 },
    totalSprintWords:  { type: Number,   default: 0 },
    isInactive:        { type: Boolean,  default: false },
    isArchived:        { type: Boolean,  default: false },
    webPin:            { type: String,   default: null },
    phoneNumber:       { type: String,   default: null },
    avatar:            { type: String,   default: null },
    bio:               { type: String,   default: '' },
    source:            { type: String,   enum: ['whatsapp', 'app'], default: 'whatsapp' },
    fcmTokens:         { type: [String], default: [] },
    notificationPrefs: {
        streakReminders: { type: Boolean, default: true },
        broadcasts:      { type: Boolean, default: true },
        goalMilestones:  { type: Boolean, default: true },
        reminderTime:    { type: String,  default: '20:00' }
    },
    appTokens: [{
        tokenHash:  String,
        deviceName: String,
        createdAt:  { type: Date, default: Date.now },
        lastUsedAt: { type: Date, default: Date.now }
    }]
});

userProfileSchema.index({ userId: 1 }, { unique: true });
userProfileSchema.index({ phoneNumber: 1 });
userProfileSchema.index({ currentStreak: 1, isArchived: 1 });
userProfileSchema.index({ 'appTokens.tokenHash': 1 });

module.exports = mongoose.model("UserProfile", userProfileSchema);
