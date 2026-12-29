const mongoose = require('mongoose');

const roomParticipantSchema = new mongoose.Schema({
    userId:          { type: String, required: true },
    name:            { type: String, required: true },
    avatar:          { type: String, default: null },
    rank:            { type: String, default: 'Unranked ⚪' },
    joinedAt:        { type: Date,   default: Date.now },
    words:           { type: Number, default: null },
    wpm:             { type: Number, default: 0 },
    submitted:       { type: Boolean, default: false },
    submittedAt:     { type: Date,   default: null },
    loggedToProfile: { type: Boolean, default: false }
}, { _id: false });

const sprintRoomSchema = new mongoose.Schema({
    code:             { type: String, required: true, unique: true, uppercase: true, trim: true },
    title:            { type: String, default: 'Writing Sprint' },
    hostUserId:       { type: String, required: true },
    hostName:         { type: String, required: true },
    visibility:       { type: String, enum: ['public', 'private'], default: 'private' },
    duration:         { type: Number, required: true, min: 5, max: 180, default: 20 },
    status:           { type: String, enum: ['waiting', 'running', 'submitting', 'finished', 'cancelled'], default: 'waiting' },
    startedAt:        { type: Date,   default: null },
    endsAt:           { type: Date,   default: null },
    submissionEndsAt: { type: Date,   default: null },
    finishedAt:       { type: Date,   default: null },
    recordSaved:      { type: Boolean, default: false },
    participants:     { type: [roomParticipantSchema], default: [] },
    createdAt:        { type: Date,   default: Date.now }
});

sprintRoomSchema.index({ status: 1, visibility: 1, createdAt: -1 });
sprintRoomSchema.index({ 'participants.userId': 1, createdAt: -1 });
// Automatically purge old rooms after 14 days to keep MongoDB lean
sprintRoomSchema.index({ createdAt: 1 }, { expireAfterSeconds: 14 * 24 * 3600 });

module.exports = mongoose.model('SprintRoom', sprintRoomSchema);
