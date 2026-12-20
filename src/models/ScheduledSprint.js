const mongoose = require('mongoose');

const scheduleSchema = new mongoose.Schema({
    groupId: String, startTime: Date, duration: Number, createdBy: String,
    isPomodoro: { type: Boolean, default: false },
    breakTime:  { type: Number, default: 5 },
    rounds:     { type: Number, default: 4 },
    retryCount: { type: Number, default: 0 },
    status: { type: String, default: 'pending' }
});

scheduleSchema.index({ startTime: 1 });

module.exports = mongoose.model("ScheduledSprint", scheduleSchema);
