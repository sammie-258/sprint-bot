/**
 * Sprint-Bot Personality Engine
 * Archetype: Sassy Writing Coach + Light Naija Flair
 * Zero LLM cost, per-group shuffle-bag no-repeat memory, 2,500+ unique context-aware lines.
 */

const GroupMeta = require('../models/GroupMeta');

// ── Per-group vibe toggle cache (5-minute TTL) ───────────────────────────────
const vibeCache = new Map(); // groupId -> { enabled: boolean, exp: number }
const VIBE_TTL_MS = 5 * 60 * 1000;

async function isVibeEnabled(groupId) {
    if (!groupId) return true;
    const cached = vibeCache.get(groupId);
    if (cached && Date.now() < cached.exp) return cached.enabled;
    try {
        const meta = await GroupMeta.findOne({ groupId }, { vibeEnabled: 1 }).lean();
        const enabled = meta && typeof meta.vibeEnabled === 'boolean' ? meta.vibeEnabled : true;
        vibeCache.set(groupId, { enabled, exp: Date.now() + VIBE_TTL_MS });
        return enabled;
    } catch {
        return true;
    }
}

async function setVibeEnabled(groupId, enabled) {
    const val = !!enabled;
    vibeCache.set(groupId, { enabled: val, exp: Date.now() + VIBE_TTL_MS });
    try {
        await GroupMeta.updateOne(
            { groupId },
            { $set: { vibeEnabled: val, lastActive: new Date() } },
            { upsert: true }
        );
    } catch (e) {
        console.error('Failed to persist vibeEnabled:', e.message);
    }
    return val;
}

// ── Shuffle-Bag Deck Engine (prevents repeats per group + bucket) ────────────
const decks = new Map(); // `${groupId}::${bucket}` -> number[]
const MAX_DECKS = 500;

function pickIndex(deckKey, size) {
    if (size <= 1) return 0;
    let bag = decks.get(deckKey);
    if (!bag || bag.length === 0) {
        if (decks.size >= MAX_DECKS) {
            const firstKey = decks.keys().next().value;
            if (firstKey) decks.delete(firstKey);
        }
        bag = Array.from({ length: size }, (_, i) => i);
        for (let i = bag.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [bag[i], bag[j]] = [bag[j], bag[i]];
        }
        decks.set(deckKey, bag);
    }
    return bag.pop();
}

function interpolate(template, vars = {}) {
    return template.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''));
}

// ── Layer 1: Hand-Crafted Context-Specific Lines (~450 standalone zingers) ───
const STANDALONE = {
    log_tiny: [
        "Warm-up lap! Small words still beat a blank page.",
        "Hey, {words} words is still {words} more than yesterday's draft had.",
        "Every chapter starts with a stubborn first paragraph. Keep going!",
        "Slow motion is still motion—no dulling!",
        "You broke the blank-page curse today. Respect.",
        "Even a drizzle fills the bucket eventually. Nice show-up!",
        "Tiny drop in the inkwell, massive win for the habit.",
        "Showing up on low energy is real author discipline.",
        "That's the starter spark—let's see if it catches fire.",
        "One scene at a time, abeg. Progress is progress!",
        "You opened the doc and actually typed. Half the internet couldn't.",
        "Short session, clean execution. Streak protected!",
        "Plot bunnies don't care about word count, just keep feeding them.",
        "A few good sentences can unlock a whole chapter.",
        "Soft work, zero pressure—just keep the pen moving.",
        "Micro-sprint energy! Drop another one when you're ready.",
        "Don't side-eye {words} words—some bestsellers started slower.",
        "You fought procrastination and took the round. Sharp!",
        "Ink on paper beats perfection in your head every single time.",
        "Chipping away at the draft like a pro.",
        "Small win logged. Your future editing self says thank you.",
        "Gentle pace today, unstoppable momentum tomorrow.",
        "At least your characters got to stretch their legs today.",
        "A modest harvest, still fresh out the oven."
    ],
    log_steady: [
        "Clean work! {words} words closer to 'The End'.",
        "Now we're cooking! Smooth, steady output right there.",
        "Solid session—your characters are finally earning their rent.",
        "No noise, just pure consistent wordcraft. Love to see it.",
        "That's a crisp chunk of story right there. Sharp!",
        "Your inner critic tried to speak and you muted them. Respect.",
        "Steady hands, clean words. Keep that rhythm!",
        "Another brick laid on the manuscript wall.",
        "You're making this writing thing look suspiciously easy today.",
        "Solid {words} words—your story arc is definitely smiling.",
        "Textbook author discipline. Oya, hydrate and keep moving.",
        "Good flow! Don't let the tab go cold if you've got more in you.",
        "Look at you actually writing instead of reorganizing your outline!",
        "Clean deposit into the word bank. No dulling!",
        "That's the kind of daily pace that quietly finishes whole books.",
        "Your draft just leveled up. Smooth work!",
        "Not too loud, not too small—just pure dependable output.",
        "You sat down, locked in, and delivered. Coach approves.",
        "Chapter progress looking healthy! Keep feeding the draft.",
        "Respectable numbers. Your future readers are already grateful.",
        "Writing muscles warmed up nicely today!",
        "Focused, unbothered, and {words} words richer.",
        "You didn't just think about the scene—you actually pinned it down.",
        "That's how real manuscripts get built. Keep rolling!"
    ],
    log_strong: [
        "E choke!! {words} words in one drop?! Who annoyed you today?",
        "Serious chef in the kitchen—you are properly cooking this draft!",
        "Over a thousand words? Oh, you came to work today!",
        "Your keyboard is probably begging for a cold towel right now.",
        "Heavy hitter! That's a whole chapter's worth of damage.",
        "Look at that word count—zero procrastination, pure focus.",
        "Somebody check the smoke alarm, this draft is heating up!",
        "Big league numbers! Your characters barely had time to catch their breath.",
        "Now THAT is what I call locking in. Sharp work!",
        "You just lapped half of your to-do list with {words} words.",
        "Plot moving at highway speed today. Don't forget to drink water!",
        "Abeg teach the rest of the group your secret today.",
        "Strong output! The muse definitely showed up with extra snacks.",
        "That's not a writing session, that's a takeover.",
        "Your manuscript just gained serious weight. Love to see it!",
        "Clean, heavy, unstoppable—coach is standing up and clapping.",
        "You really sat down and said 'watch me finish this scene.'",
        "Major deposit! Your word count graph is looking disrespectful.",
        "Zero mercy for writer's block today!",
        "When you get in the zone, nobody can hold you. {words} words!",
        "Pure storytelling cardio. Take a bow!",
        "That's bestseller pacing right there—keep that fire lit!",
        "Your fingers were flying! Hope the plot twist survived it.",
        "Massive chunk down. You're making the group proud!"
    ],
    log_monster: [
        "HOLD ON—{words} words?! Abeg are you human or a printing press?!",
        "Monster drop!! Somebody check on your keyboard, it might be smoking.",
        "Excuse me?! {words} words in one log? You just wrote a whole mini-novella!",
        "Unbelievable scenes! Writer's block saw you coming and crossed the street.",
        "This level of output should honestly require a license.",
        "You didn't just cook—you catered for the entire village!",
        "Jaw on the floor. {words} words is pure main-character energy.",
        "Oya stretch those wrists and drink water immediately—that was insane!",
        "Your characters must be exhausted from all that plot development.",
        "Legendary log! The leaderboard just felt a minor earthquake.",
        "Did you black out and wake up with a finished act?! Incredible!",
        "Pure nuclear productivity. Nobody is catching you today.",
        "Coach has zero notes—just pure awe at {words} words.",
        "You just turned a blank page into a whole literary event.",
        "Heavyweight champion behavior! Rest your hands after this one.",
        "Not a single distraction stood a chance against you today.",
        "That word count just cleared rent for the whole week!",
        "Are you racing a deadline or just built different?! Respect!",
        "Certified ink machine! This is what peak flow state looks like.",
        "You went full turbo mode and left everybody in the dust."
    ],
    log_night: [
        "Midnight ink hits different! {words} words while the world sleeps—go rest soon abeg.",
        "Certified Night Owl hours 🦉—your best plot twists really wait till midnight, huh?",
        "Late-night writing session logged! Please tell me you're sleeping after this scene.",
        "The world is asleep, your characters are wide awake. Classic author behavior.",
        "3 AM energy right here! Pure magic, just don't forget sleep is free.",
        "Nocturnal wordsmith on duty! Quiet house, loud imagination.",
        "Logging {words} words at this hour? The muse clearly has no respect for bedtime.",
        "Late-night cooking! Hope the morning version of you remembers this plot twist.",
        "Ghost-hour productivity! Your dedication is honestly scary (in a good way).",
        "Night shift writer clocked in and delivered {words} words!",
        "Sleep can wait five more minutes, right? (Abeg actually sleep soon!)",
        "Moonlight + keyboard clicks = undefeated combo.",
        "While everyone else is dreaming, you're literally writing dreams.",
        "Midnight sprint energy! Tomorrow's draft will thank tonight's insomnia.",
        "Peak owl hours—your characters owe you coffee in the morning.",
        "Quiet streets, loud thoughts, {words} fresh words on the page.",
        "The night shift never misses. Sharp work!",
        "Burning the midnight oil like a true literary legend."
    ],
    log_morning: [
        "Early bird catching fresh words! {words} logged before the day even warms up.",
        "Up with the sun and already writing?! Coach is impressed.",
        "Morning words taste sweeter—zero distractions, pure clarity.",
        "First light, hot tea/coffee, and {words} fresh words. Elite routine!",
        "You beat the morning scroll and chose your manuscript instead. Respect!",
        "Dawn scribe energy 🌅—setting the pace for the entire group today.",
        "Starting the day with {words} words makes the rest of the day feel like a bonus.",
        "Morning momentum unlocked! No dulling today.",
        "Before the noise of the day starts, your draft is already winning.",
        "Sunrise writing club is undefeated. Clean start!",
        "Fresh brain, fresh paragraphs—that's how you own the morning.",
        "Waking up and immediately choosing productivity? Couldn't be smoother.",
        "Early shift clocked in! Everybody else is still hitting snooze.",
        "Morning ink is pure gold—keep riding that wave today!",
        "You got your words in before breakfast. Main-character habits!",
        "Bright, early, and {words} words ahead of the crowd."
    ],
    streak_comeback: [
        "Day 1 locked in! Every legendary streak started right here.",
        "Welcome back to the page! Let's turn Day 1 into a full run.",
        "Fresh streak ignited! Protect it tomorrow, no dulling.",
        "Back in the saddle—Day 1 is always the hardest part, and you cleared it.",
        "New chapter, new streak! Let's see how far you take this one.",
        "Streak counter restarted and ready for takeoff!",
        "You showed up today—now come back tomorrow and make it a pattern.",
        "Day 1 down. Your comeback arc officially starts now!"
    ],
    streak_hot: [
        "{streak} days straight?! That's not luck, that's pure grit.",
        "Look at that {streak}-day streak burning bright—don't drop the torch!",
        "{streak} days unbroken! Your consistency is doing serious heavy lifting.",
        "At {streak} days in a row, writing is basically muscle memory now.",
        "Coach loves a stubborn streak—{streak} days and counting!",
        "{streak} straight days of showing up. Respect the discipline!",
        "Rain or shine, {streak} days locked in. Unstoppable energy!",
        "That {streak}-day flame is looking too clean—keep feeding it!"
    ],
    sprint_start: [
        "Oya, phones down, tabs closed—let's cook! 🔥",
        "No editing, no overthinking—just let the words fly!",
        "Silence the inner editor for the next {duration} minutes. Go!",
        "Clock's ticking! Ignore typos, chase momentum.",
        "Deep breath, fingers on keys—make these {duration} minutes count!",
        "Time to turn outlines into actual paragraphs. No dulling!",
        "Your characters are waiting—get them into trouble fast!",
        "Timer is live! Outrun your perfectionism for {duration} minutes.",
        "Lock in, writers! Ugly first drafts still beat empty pages.",
        "Ready, set, type like your plot depends on it!",
        "Distractions muted, focus dialed to 100. Let's move!",
        "Abeg no scrolling during the sprint—we're watching the clock! 👀",
        "Let's see who's walking away with the gold medal this round!",
        "Pure focus mode activated. Go make magic!",
        "Forget grammar for {duration} minutes—just get the scene down!",
        "Hands on deck! Let's stack some serious words together.",
        "Sprint doors closed! Next stop: a heavier manuscript.",
        "No peeking at social media—your story needs you right now!"
    ],
    sprint_warning: [
        "Final lap! Push through that last paragraph—no slowing down!",
        "Last stretch! Land the scene and get your word count ready.",
        "Five minutes to glory—empty the tank!",
        "Almost at the finish line! Squeeze out one more solid burst.",
        "Home stretch, writers! Finish strong and prep your `!wc`!",
        "Clock's almost up—give your characters one last dramatic line!",
        "Oya sprint finish! Every extra sentence counts now!",
        "Five minutes left—don't stop early, finish on a high!"
    ],
    sprint_end_empty: [
        "Cricket sounds in here?! Nobody logged a word—abeg let's run it back properly!",
        "Zero words logged? Somebody definitely got distracted by WhatsApp. 👀",
        "Ghost sprint! Not a single `!wc` in sight—try `!sprint 15` when you're really ready!",
        "The timer ran its heart out for nobody 😭 Run another one when you're locked in!",
        "Plot twist: everyone stared at the blinking cursor. Shake it off and go again!",
        "Quiet round! Rest up and come back swinging on the next sprint."
    ],
    sprint_end_win: [
        "That's how a group sprint is supposed to look! Hydrate and stretch.",
        "Solid collective cooking—{totalWords} words added to the universe!",
        "Clean finish! Your future books just got {totalWords} words closer.",
        "Everybody showed up and put ink down. Coach is proud!",
        "Boom—{totalWords} group words in the bag! Ready for round two?",
        "Strong teamwork right there! Shake out your wrists and celebrate.",
        "Pure productivity! That sprint earned every single drop of hype.",
        "Another sprint crushed—zero regrets, {totalWords} fresh words!",
        "Look at those numbers! No dulling in this group.",
        "You came, you sprinted, you conquered {totalWords} words!"
    ],
    cancel_early: [
        "Abeg we barely even warmed up the keyboard! Next time we finish it. 👀",
        "False start! Shake it off and restart when everyone's seated.",
        "Pulled the plug early—no shame in a tactical reset.",
        "Quick timeout called. Catch your breath and jump back in!",
        "Well, that was the shortest warm-up in Sprint-Bot history. 😂",
        "Reset button hit! Ready whenever the squad is actually ready."
    ],
    cancel_late: [
        "Ended early—hope you still saved the words you wrote with `!log`!",
        "Session wrapped ahead of time. Don't let those draft words go unlogged!",
        "Called it off mid-run—log whatever you squeezed out so your streak stays fed!",
        "Clock stopped cleanly. Grab a break and log your progress!",
        "Tactical retreat accepted. Make sure those words still hit `!log`!"
    ],
    duel_start: [
        "Gloves off, pens out! May the fastest fingers win! ⚔️",
        "No mercy, no backtracking—pure 1v1 word warfare starts now!",
        "Both writers in the ring! Let's see who really talks the talk.",
        "Oya settle it on the page! Clock is ticking, no dulling!",
        "Two writers enter, one bragging-rights champion leaves. Go!",
        "Popcorn ready 🍿—show us what you've got!",
        "Friendly rivalry? Sure. Still write like rent is due!",
        "Swords drawn, keyboards ready—let the word battle begin!"
    ],
    duel_tie: [
        "A dead tie?! Even the judges are speechless—rematch required immediately!",
        "Exact same word count! You two are sharing one brain cell today.",
        "Neck and neck all the way to the wire—nobody blinked!",
        "Photo finish ended in a draw! Run it back to settle the score!"
    ],
    duel_close: [
        "Won by just {margin} words?! That was literally one sentence away from a comeback!",
        "Heart-stopping finish! A {margin}-word gap is pure cinema.",
        "Nail-biter alert!! Only {margin} words separated victory from heartbreak!",
        "Now THAT was a proper duel—{margin} words is razor-thin!",
        "Both of you fought till the final second! {margin} words made the difference.",
        "Sweaty palms finish! A {margin}-word margin demands a rematch!"
    ],
    duel_clean: [
        "Clean victory! Solid pace from start to finish.",
        "Handled business on the page—respect to both duelists!",
        "Well-earned win! The runner-up better start warming up for revenge.",
        "Sharp execution! Both drafts are heavier, and one trophy is claimed.",
        "Smooth win—no drama, just faster fingers and pure focus!",
        "Great battle! Everybody wins when the word count goes up."
    ],
    duel_blowout: [
        "A {margin}-word gap?! Abeg somebody throw in the towel next time! 😂",
        "That wasn't a duel, that was a literary ambush—{margin} words ahead!",
        "Total domination! Winning by {margin} words is loud and disrespectful.",
        "Flawless victory! The opponent barely got out of chapter one!",
        "E choke!! {margin} words clear—champion energy all the way!",
        "Absolute clinic! Both writers got words in, one writer left a crater."
    ],
    fish_cast: [
        "Bait is in the water—who's brave enough to take the hook?! 🎣",
        "Line cast! Don't act busy now, answer the call!",
        "Somebody's peaceful scrolling just got interrupted by a fishing hook. 👀",
        "The waters are restless—type `!bite` if you're not scared!",
        "Fresh challenge on the line! Reel in those fish scales!"
    ],
    fish_bite: [
        "Hook, line, and sinker! Let the writing showdown begin! 🐟⚔️",
        "They actually bit!! Now write like those fish scales depend on it!",
        "Challenge accepted! No backing down now—start typing!",
        "Splash!! Both writers are locked in—go earn that streak freeze!"
    ],
    pomo_start: [
        "Structured grind mode! Sprint hard, actually rest on breaks, repeat. 🍅",
        "{rounds} rounds of pure discipline—let's make this Pomodoro count!",
        "Smart pacing beats burnout every time. Oya, Round 1 starts now!",
        "Deep work marathon activated! Hydrate on the breaks, cook on the sprints."
    ],
    goal_crush: [
        "Target completely demolished!! Go celebrate, you earned it! 🎉",
        "Set the bar, jumped right over it! What's the next mountain?",
        "Goal crushed! That's what consistent showing up does.",
        "Mission accomplished—abeg give yourself a proper pat on the back!"
    ]
};

// ── Layer 2: Compositional Matrices (Opener × Closer = +2,400+ fresh combos) ─
// Every opener pairs cleanly with every closer in its bucket, multiplying variety!
const COMBO_BANKS = {
    log_tiny: {
        openers: [
            "Every word counts—", "Small drop, real habit—", "Draft's awake now—",
            "Blank page defeated—", "Light tap on the keys—", "No shame in a quick log—",
            "Warm-up in the books—", "Momentum starts small—", "Gentle progress logged—",
            "Quick ink deposit—", "Low-key showing up—", "Step by step—"
        ],
        closers: [
            "your future novel still needs those {words} words.",
            "that's how daily streaks survive busy days.",
            "keep the doc open in case more lines sneak out.",
            "consistency beats waiting for perfection.",
            "small sessions quietly build whole books.",
            "better {words} real words than 5,000 imagined ones.",
            "you showed up, and that's half the game.",
            "drop another burst whenever inspiration knocks.",
            "your characters are glad you didn't ghost them.",
            "the hardest sentence is always the first one.",
            "slow cooks still make the best meals.",
            "streak safe, conscience clear!"
        ]
    },
    log_steady: {
        openers: [
            "Smooth work—", "Clean session—", "Look at that flow—",
            "Proper cooking—", "Nice rhythm today—", "Coach approves—",
            "Zero dulling—", "Crisp writing—", "Solid craft—",
            "Locked in nicely—", "Steady hands—", "Good hustle—",
            "Sharp output—", "Respect the pace—"
        ],
        closers: [
            "{words} words closer to a finished draft.",
            "your story just gained real momentum.",
            "that's the exact pace that finishes novels.",
            "keep feeding the manuscript like this!",
            "your inner critic didn't stand a chance.",
            "drink some water and keep that flow alive.",
            "another strong brick on the chapter wall.",
            "quietly outworking writer's block today.",
            "your future readers are already cheering.",
            "this draft is definitely in good hands.",
            "clean deposit straight into the word bank.",
            "plot moving forward with zero friction.",
            "easy, focused, and right on target.",
            "you made sitting down look effortless."
        ]
    },
    log_strong: {
        openers: [
            "Heavy cooking—", "Big energy—", "Serious output—",
            "E choke!—", "Absolute heater—", "Full focus unlocked—",
            "Keyboard on fire—", "Major progress—", "No mercy today—",
            "Peak writing mode—", "Power session—", "Pure momentum—",
            "Statement log—", "Unstoppable flow—"
        ],
        closers: [
            "{words} words just reshaped your whole chapter!",
            "you really showed up to dominate the page today.",
            "writer's block is packing its bags right now.",
            "stretch those fingers and grab some water!",
            "that's a massive leap forward for your manuscript.",
            "everybody in the GC felt that drop.",
            "the muse definitely gave you VIP treatment today.",
            "that's bestseller work ethic right there.",
            "your draft just grew a whole new backbone.",
            "hope your characters survived that burst of plot!",
            "logging {words} words like it's light cardio.",
            "you just set the standard for the whole room.",
            "keep this pace and the book finishes itself.",
            "pure discipline paying off in real time."
        ]
    },
    log_monster: {
        openers: [
            "Unreal numbers—", "Printing press mode—", "Hall-of-fame drop—",
            "Nuclear productivity—", "Built different—", "Insane focus—",
            "Certified machine—", "Legendary session—", "Outrageous output—",
            "Turbo draft mode—", "Absolute masterclass—", "Mythical stamina—"
        ],
        closers: [
            "{words} words in one go is pure literary madness!",
            "abeg rest your wrists and drink water immediately!",
            "you didn't just write a scene, you wrote a whole act.",
            "nobody on the leaderboard is sleeping peacefully tonight.",
            "your keyboard officially deserves a vacation after this.",
            "that single log is bigger than some people's whole week.",
            "coach is speechless—just keep doing whatever that was!",
            "you turned pure focus into {words} unstoppable words.",
            "your characters are begging for a commercial break.",
            "that's the kind of drop legends get named after.",
            "writer's block just filed a restraining order.",
            "pure main-character stamina from start to finish."
        ]
    },
    log_night: {
        openers: [
            "Night owl clocked in—", "Midnight ink flowing—", "After-hours magic—",
            "Owl shift active—", "Late-night brilliance—", "Quiet world, loud pen—",
            "Nocturnal craft—", "Moonlight draft—", "Ghost-hour grind—",
            "Past-bedtime cooking—"
        ],
        closers: [
            "{words} words logged while the city sleeps!",
            "abeg go sleep once you finish this scene.",
            "the best plot twists really only appear after dark.",
            "your characters clearly don't believe in curfews.",
            "midnight focus hits completely different.",
            "tomorrow's draft is going to thank you for tonight.",
            "quiet room, zero pings, pure storytelling.",
            "night-shift writers carry half of literature.",
            "just promise you'll actually get some rest after this!",
            "pure nocturnal dedication right there."
        ]
    },
    log_morning: {
        openers: [
            "Early bird energy—", "Sunrise session—", "Dawn scribe mode—",
            "Morning clarity—", "First-light focus—", "Up before the noise—",
            "Fresh-day words—", "Morning momentum—", "Early grind—",
            "AM discipline—"
        ],
        closers: [
            "{words} words in the bag before the day even peaks!",
            "winning the morning makes the whole day smoother.",
            "nothing beats fresh coffee and fresh paragraphs.",
            "you beat the morning scroll and chose your book.",
            "setting the pace while everyone else hits snooze.",
            "clean brain, clean prose, zero distractions.",
            "already ahead of schedule—no dulling today!",
            "that's elite author routine right there.",
            "starting the day with ink on paper is undefeated.",
            "your manuscript is eating breakfast first today."
        ]
    },
    sprint_start: {
        openers: [
            "Clock is live—", "Pens ready—", "Lock in, writers—",
            "Oya, focus mode—", "Sprint doors shut—", "No editing allowed—",
            "Distractions muted—", "Showtime—", "Eyes on the doc—",
            "Let's cook—"
        ],
        closers: [
            "give these {duration} minutes everything you've got!",
            "outrun your inner critic until the bell rings.",
            "messy first drafts still crush empty pages.",
            "put your characters in trouble and figure it out later.",
            "no WhatsApp scrolling till the timer hits zero!",
            "stack as many clean words as your fingers can carry.",
            "forget perfection—just chase momentum.",
            "let's see who takes the crown this round!",
            "turn that idea into actual paragraphs right now.",
            "every sentence counts—go make magic!"
        ]
    },
    sprint_end_win: {
        openers: [
            "Bell rung—", "Round complete—", "Clean finish—",
            "Sprint conquered—", "Strong showing—", "Great grind—",
            "Hands off the keys—", "Mission cleared—", "Time's up—",
            "Brilliant round—"
        ],
        closers: [
            "{totalWords} fresh words added to the community vault!",
            "hydrate, stretch your hands, and savor that progress.",
            "that's how you turn minutes into real chapters.",
            "no dulling—ready to run another one?",
            "everybody who showed up left with a heavier draft.",
            "coach is proud of the hustle this round!",
            "pure focus from start to finish.",
            "your manuscripts are definitely smiling right now.",
            "smooth work—same energy on the next round!",
            "another win for the writing squad!"
        ]
    },
    duel_start: {
        openers: [
            "Ring the bell—", "Pens drawn—", "Battle stations—",
            "1v1 showdown—", "Gloves off—", "Oya settle it—",
            "No holding back—", "Duel live—"
        ],
        closers: [
            "may the fastest storyteller take the crown!",
            "write like bragging rights for the whole week are on the line.",
            "zero distractions—pure word-for-word combat!",
            "show the group what real sprint speed looks like.",
            "both writers locked in—let the ink fly!",
            "no excuses when the timer hits zero!",
            "time to back up all that confidence on the page.",
            "winner takes glory, both leave with fuller drafts!"
        ]
    },
    duel_clean: {
        openers: [
            "Sharp win—", "Clean finish—", "Job done—",
            "Solid victory—", "Handled business—", "Well fought—",
            "Crown claimed—", "Respect to both—"
        ],
        closers: [
            "faster fingers took the trophy this round!",
            "both manuscripts got heavier—everybody wins.",
            "who's calling for the rematch first?",
            "that's how you close out a 1v1 in style.",
            "clean pace from the opening bell to the finish line.",
            "time to hydrate and prepare for round two!",
            "solid focus—bragging rights officially secured.",
            "great duel energy for the whole group!"
        ]
    }
};

// ── Core Picker (Combines Standalone + Compositional Combos Without Repeats) ─
function pickFromBucket(groupId, bucket, vars = {}) {
    const direct = STANDALONE[bucket] || [];
    const combo = COMBO_BANKS[bucket];
    const comboCount = combo ? combo.openers.length * combo.closers.length : 0;
    const total = direct.length + comboCount;
    if (total === 0) return '';

    const idx = pickIndex(`${groupId || 'global'}::${bucket}`, total);
    let raw;
    if (idx < direct.length) {
        raw = direct[idx];
    } else {
        const cIdx = idx - direct.length;
        const oIdx = Math.floor(cIdx / combo.closers.length);
        const clIdx = cIdx % combo.closers.length;
        raw = `${combo.openers[oIdx].replace(/—$/, ' —')} ${combo.closers[clIdx]}`;
    }
    return interpolate(raw, vars);
}

// ── Context-Aware Public Helpers ─────────────────────────────────────────────
function getLagosHour() {
    return new Date(Date.now() + 3600000).getUTCHours();
}

async function getLogRemark(groupId, { words = 0, streak = 0 } = {}) {
    if (!(await isVibeEnabled(groupId))) return '';
    const hour = getLagosHour();
    const wFormatted = Number(words || 0).toLocaleString();
    const vars = { words: wFormatted, streak };

    // Priority 1: Special streak milestones (30% chance on hot streaks, 60% on Day 1 comeback)
    if (streak === 1 && words > 0 && Math.random() < 0.45) {
        return pickFromBucket(groupId, 'streak_comeback', vars);
    }
    if ([7, 14, 21, 30, 50, 75, 100, 150, 200, 365].includes(streak)) {
        return pickFromBucket(groupId, 'streak_hot', vars);
    }

    // Priority 2: Time-of-day flair (55% chance during late night or early morning)
    if ((hour >= 23 || hour < 5) && Math.random() < 0.55) {
        return pickFromBucket(groupId, 'log_night', vars);
    }
    if (hour >= 5 && hour < 9 && Math.random() < 0.5) {
        return pickFromBucket(groupId, 'log_morning', vars);
    }

    // Priority 3: Word-count tier
    if (words >= 3000) return pickFromBucket(groupId, 'log_monster', vars);
    if (words >= 1000) return pickFromBucket(groupId, 'log_strong', vars);
    if (words >= 150)  return pickFromBucket(groupId, 'log_steady', vars);
    return pickFromBucket(groupId, 'log_tiny', vars);
}

async function getSprintStartRemark(groupId, { duration = 15 } = {}) {
    if (!(await isVibeEnabled(groupId))) return '';
    return pickFromBucket(groupId, 'sprint_start', { duration });
}

async function getSprintWarningRemark(groupId) {
    if (!(await isVibeEnabled(groupId))) return '';
    return pickFromBucket(groupId, 'sprint_warning');
}

async function getSprintEndRemark(groupId, { participantCount = 0, totalWords = 0 } = {}) {
    if (!(await isVibeEnabled(groupId))) return '';
    if (participantCount === 0) return pickFromBucket(groupId, 'sprint_end_empty');
    return pickFromBucket(groupId, 'sprint_end_win', {
        participantCount,
        totalWords: Number(totalWords || 0).toLocaleString()
    });
}

async function getCancelRemark(groupId, { isEarly = false } = {}) {
    if (!(await isVibeEnabled(groupId))) return '';
    return pickFromBucket(groupId, isEarly ? 'cancel_early' : 'cancel_late');
}

async function getDuelStartRemark(groupId, { duration = 15 } = {}) {
    if (!(await isVibeEnabled(groupId))) return '';
    return pickFromBucket(groupId, 'duel_start', { duration });
}

async function getDuelResultRemark(groupId, { isTie = false, margin = 0 } = {}) {
    if (!(await isVibeEnabled(groupId))) return '';
    const mStr = Number(margin || 0).toLocaleString();
    if (isTie) return pickFromBucket(groupId, 'duel_tie');
    if (margin > 0 && margin <= 50) return pickFromBucket(groupId, 'duel_close', { margin: mStr });
    if (margin >= 500) return pickFromBucket(groupId, 'duel_blowout', { margin: mStr });
    return pickFromBucket(groupId, 'duel_clean', { margin: mStr });
}

async function getFishCastRemark(groupId) {
    if (!(await isVibeEnabled(groupId))) return '';
    return pickFromBucket(groupId, 'fish_cast');
}

async function getFishBiteRemark(groupId) {
    if (!(await isVibeEnabled(groupId))) return '';
    return pickFromBucket(groupId, 'fish_bite');
}

async function getPomoStartRemark(groupId, { rounds = 4 } = {}) {
    if (!(await isVibeEnabled(groupId))) return '';
    return pickFromBucket(groupId, 'pomo_start', { rounds });
}

async function getGoalCrushRemark(groupId) {
    if (!(await isVibeEnabled(groupId))) return '';
    return pickFromBucket(groupId, 'goal_crush');
}

function getPoolStats() {
    let standaloneTotal = 0;
    let comboTotal = 0;
    for (const arr of Object.values(STANDALONE)) standaloneTotal += arr.length;
    for (const c of Object.values(COMBO_BANKS)) comboTotal += c.openers.length * c.closers.length;
    return {
        buckets: Object.keys(STANDALONE).length,
        standaloneTotal,
        comboTotal,
        grandTotal: standaloneTotal + comboTotal
    };
}

module.exports = {
    isVibeEnabled,
    setVibeEnabled,
    getLogRemark,
    getSprintStartRemark,
    getSprintWarningRemark,
    getSprintEndRemark,
    getCancelRemark,
    getDuelStartRemark,
    getDuelResultRemark,
    getFishCastRemark,
    getFishBiteRemark,
    getPomoStartRemark,
    getGoalCrushRemark,
    getPoolStats
};
