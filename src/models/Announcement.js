const mongoose = require('mongoose');

const announcementSchema = new mongoose.Schema({
    title:     { type: String, default: 'Sprint Bot Announcement' },
    message:   { type: String, default: '' },
    hasImage:  { type: Boolean, default: false },
    source:    { type: String, enum: ['instant', 'scheduled'], default: 'instant' },
    createdAt: { type: Date, default: Date.now }
});

announcementSchema.index({ createdAt: -1 });

module.exports = mongoose.model('Announcement', announcementSchema);
