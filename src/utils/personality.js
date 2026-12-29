/**
 * Sprint-Bot Personality Engine
 * Modes:
 *   - 'sassy': Sassy Writing Coach + Light Naija Flair (default)
 *   - 'spicy': Spicy Coach (18+ custom pool, admin-gated)
 *   - 'off':   Classic Clean (minimal replies)
 * Zero LLM cost, per-group shuffle-bag no-repeat memory, 3,600+ unique context-aware lines.
 */

const GroupMeta = require('../models/GroupMeta');

const VIBE_MODES = ['off', 'sassy', 'spicy'];

// ── Per-group vibe mode cache (5-minute TTL) ─────────────────────────────────
const vibeCache = new Map(); // groupId -> { mode: string, exp: number }
const VIBE_TTL_MS = 5 * 60 * 1000;

async function getVibeMode(groupId) {
    if (!groupId) return 'sassy';
    const cached = vibeCache.get(groupId);
    if (cached && Date.now() < cached.exp) return cached.mode;
    try {
        const meta = await GroupMeta.findOne({ groupId }, { vibeMode: 1, vibeEnabled: 1 }).lean();
        let mode = 'sassy';
        if (meta) {
            if (typeof meta.vibeMode === 'string' && VIBE_MODES.includes(meta.vibeMode)) {
                mode = meta.vibeMode;
            } else if (meta.vibeEnabled === false) {
                mode = 'off';
            }
        }
        vibeCache.set(groupId, { mode, exp: Date.now() + VIBE_TTL_MS });
        return mode;
    } catch {
        return 'sassy';
    }
}

async function setVibeMode(groupId, mode) {
    const normalized = VIBE_MODES.includes(mode) ? mode : 'sassy';
    vibeCache.set(groupId, { mode: normalized, exp: Date.now() + VIBE_TTL_MS });
    try {
        await GroupMeta.updateOne(
            { groupId },
            { $set: { vibeMode: normalized, vibeEnabled: normalized !== 'off', lastActive: new Date() } },
            { upsert: true }
        );
    } catch (e) {
        console.error('Failed to persist vibeMode:', e.message);
    }
    return normalized;
}

async function isVibeEnabled(groupId) {
    return (await getVibeMode(groupId)) !== 'off';
}

async function setVibeEnabled(groupId, enabled) {
    const mode = await setVibeMode(groupId, enabled ? 'sassy' : 'off');
    return mode !== 'off';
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

// ── SPICY MODE (Custom User-Provided Pool) ──────────────────────────────────
const SPICY_STANDALONE = {
  log_tiny: [
    "Only {words}? Weak little drip from a needy cunt. Still counts for day {streak}.",
    "Aww, {words}. Barely enough to edge on. Streak stays at {streak}, you pathetic slut.",
    "Tiny {words}. I’m almost embarrassed for you… almost. Day {streak} locked, whore.",
    "You call {words} writing? Cute. Keep the streak breathing at {streak}, you desperate thing.",
    "Such a weak little load of {words}. Still proud of you for crawling in. Day {streak}.",
    "{words}? Almost nothing. Yet here you are, still earning day {streak} like a good little slut.",
    "Barely {words}. I’m laughing and hard over how desperate you look. Streak {streak}.",
    "Look at that pathetic {words}. Streak {streak} continues because you’re too fucking needy to quit.",
    "Only {words} today. You’re lucky I’m the forgiving kind of dominant. Day {streak}.",
    "Tiny drop of {words}. Still hotter than zero. Keep crawling for me, day {streak} is yours.",
    "{words} words. Weak. Useful. Don’t stop now, you filthy writing whore. Streak sits at {streak}.",
    "A cute little {words}. I’ll take it. Day {streak} belongs to the needy ones who beg for it.",
    "Just {words}. You’re edging the streak instead of the page. Day {streak} still counts.",
    "Pathetic {words}. I’m still keeping you. Streak {streak}."
  ],
  log_steady: [
    "{words} words. Solid, steady, and still somehow slutty. Day {streak} locked in, good girl.",
    "Nice clean {words}. You’re putting in real work and I’m not even mad about it.",
    "Steady {words} again. You keep showing up like a good little writing whore. Streak {streak}.",
    "{words} on the board. Not flashy, just consistent. That’s hotter than you think.",
    "Decent haul of {words}. Keep grinding like this and I’ll keep calling you mine. Day {streak}.",
    "You delivered {words} without drama. Reliable and a little pathetic. Perfect combo.",
    "{words} words logged. Quiet competence looks good on you. Streak sits at {streak}.",
    "Solid middle-of-the-road {words}. Still earned that day {streak}, don’t get cocky.",
    "Steady {words}. You’re becoming my favorite kind of consistent slut. Day {streak}.",
    "{words} again. No fireworks, just reliable filth. I like that. Streak {streak}.",
    "Clean {words}. You’re training yourself well for me. Keep going, day {streak} is yours.",
    "Another solid {words}. The quiet ones always last longest under me. Streak climbs to {streak}.",
    "Reliable {words}. You’re learning how to be useful. Day {streak}.",
    "Steady output of {words}. Good little machine. Streak {streak}."
  ],
  log_strong: [
    "{words} words. Now we’re talking. You actually showed up and performed. Day {streak}.",
    "Look at you dumping {words} like it’s nothing. Filthy and impressive. Streak {streak}.",
    "Strong {words} today. You’re working hard and looking good doing it. Keep going.",
    "{words}? That’s real volume. Proud of this messy, productive version of you. Day {streak}.",
    "You just dropped {words} without crying about it. Hot. Streak climbs to {streak}.",
    "Proper {words} on the log. You’re starting to look dangerous. Day {streak} secured.",
    "That’s {words} of actual effort. I’m allowed to be impressed and still call you a slut.",
    "Big clean {words}. You earned every bit of praise and every bit of degradation. Streak {streak}.",
    "{words} words. You’re finally fucking producing. Day {streak} looks good on you.",
    "Strong session of {words}. Keep that energy and I’ll keep rewarding you. Streak {streak}.",
    "You pushed out {words} like you meant it. Good girl. Day {streak} is locked.",
    "Real numbers: {words}. I’m proud and still going to use you. Streak {streak}.",
    "Hard {words}. You’re earning the right to be called mine. Day {streak}.",
    "Strong and filthy {words}. Keep feeding me. Streak {streak}."
  ],
  log_monster: [
    "{words}. Absolute monster numbers. You’re unhinged and I love it. Day {streak}.",
    "You just vomited {words} words. Disgusting volume. Perfect. Streak {streak} is yours.",
    "Monster session of {words}. You’re broken in the best way. Keep breaking for me.",
    "{words} words logged. That’s not writing, that’s a public service. Day {streak}.",
    "Insane {words}. You’re making everyone else look soft. Streak sits pretty at {streak}.",
    "You dumped {words} like it cost nothing. Filthy output. I’m impressed and slightly worried.",
    "Absolute unit of a session: {words}. Streak {streak} never stood a chance.",
    "{words} words. You’re a writing machine and a needy little slut at the same time. Day {streak}.",
    "Monster {words}. You went feral and I respect that. Day {streak} is claimed.",
    "You just annihilated the page with {words}. Keep being this broken. Streak {streak}.",
    "{words} words. That’s not effort, that’s possession. Day {streak} belongs to you.",
    "Unholy volume of {words}. You’re dangerous when you get like this. Streak {streak}.",
    "You lost control and gave me {words}. Perfect. Day {streak}.",
    "Feral {words}. Stay this ruined for me. Streak {streak}."
  ],
  log_night: [
    "Late-night {words} while the world sleeps. Desperate and productive. Hot combo. Streak {streak}.",
    "Writing at this hour with {words}? You’re a nocturnal little freak. Day {streak} claimed.",
    "Midnight words: {words}. Can’t sleep so you write instead. Pathetic. Attractive. Streak {streak}.",
    "Still going at this hour for {words}. The dedication is slutty as hell. Day {streak}.",
    "Night shift {words} logged. You belong to the keyboard right now. Streak {streak} continues.",
    "Only the needy write {words} this late. Good. Stay needy. Day {streak}.",
    "Late {words}. The rest of the world is asleep and you’re still performing. Filthy. Streak {streak}.",
    "Night owl {words}. You’re too restless to stop. I like that. Day {streak}.",
    "Dark hours and {words} already in. Desperate energy looks good on you. Streak {streak}.",
    "Writing in the quiet with {words}. Keep feeding that late-night hunger. Day {streak}.",
    "Late and aching for {words}. Good. Stay up for me. Streak {streak}.",
    "Night-time {words}. You’re mine when the lights are out. Day {streak}."
  ],
  log_morning: [
    "Early {words} before the day even starts. Ambitious little slut. Day {streak}.",
    "Morning words: {words}. You’re already performing and the sun’s barely up. Streak {streak}.",
    "First light and already {words} deep. Impressive and a little unhinged. Day {streak}.",
    "Sunrise session of {words}. You woke up and chose violence against the blank page. Streak {streak}.",
    "Early bird with {words} already logged. Disgustingly productive. Keep it up. Day {streak}.",
    "Morning haul of {words}. The day hasn’t started and you’re already ahead. Filthy. Streak {streak}.",
    "Dawn {words}. You started the day by earning it. Good. Day {streak}.",
    "First thing in the morning and already {words}. Ambitious whore. Streak {streak}.",
    "Early {words} logged. Most people are still soft and you’re already working. Day {streak}.",
    "Sunrise {words}. You’re training yourself hard for me. Keep going. Streak sits at {streak}.",
    "Morning {words}. You woke up already owned. Day {streak}.",
    "Early and already giving me {words}. Good girl. Streak {streak}."
  ],
  streak_comeback: [
    "Day 1 again with {words}. Fresh start, same needy energy. Don’t waste it.",
    "Back on day {streak} after falling off. {words} to prove you’re still in it. Good.",
    "Comeback day. {words} logged and streak resets to 1. Try not to fuck it up this time.",
    "New streak, day 1, {words} on the board. The slate’s clean. Stay useful.",
    "You crawled back with {words}. Day {streak} starts now. Make it count, slut.",
    "Day 1 reboot. {words} already in. Don’t disappear again.",
    "Streak reset to {streak}. {words} to open. Prove you mean it this time.",
    "Fresh day 1 with {words}. I’m watching. Don’t disappoint me again.",
    "You came back for {words}. Day 1. Don’t make me wait next time.",
    "Streak reborn at {streak}. {words} to start. Earn it."
  ],
  streak_hot: [
    "Day {streak} with {words}. Milestone hit. You’re actually dangerous when consistent.",
    "Streak {streak} locked and {words} delivered. Hot streak energy, keep feeding it.",
    "Look at that {streak}-day fire. {words} just poured gasoline on it. Don’t stop.",
    "Milestone day {streak} and you still dropped {words}. Filthy consistency. Proud of you.",
    "Day {streak} achieved. {words} on top of it. You’re becoming a problem in the best way.",
    "Streak {streak} and still producing {words}. You’re locked in. Stay that way.",
    "Hot streak day {streak}. {words} just made it hotter. Don’t cool off now.",
    "Day {streak} milestone with {words}. You’re proving the needy ones last longest.",
    "Streak {streak} and still this hungry. Good. Keep going.",
    "Day {streak} with {words}. You’re becoming mine more every day."
  ],
  sprint_start: [
    "Sprint is live for {duration} minutes. Time to earn it, writing whores.",
    "{duration} minutes on the clock. No excuses, just words. Move.",
    "Sprint window open: {duration} minutes. Perform or get left behind.",
    "Clock’s running for {duration}. Show me what that keyboard is for.",
    "{duration}-minute sprint started. Don’t waste the window. Write dirty and fast.",
    "Timer set for {duration}. Get to work, slut.",
    "{duration} minutes of pressure. Prove you can take it.",
    "Sprint live. {duration} minutes. No mercy, just output.",
    "{duration} minutes. Make them count or get exposed.",
    "Clock’s live for {duration}. Write like you belong to it."
  ],
  sprint_warning: [
    "Five minutes left. Finish strong and get ready to drop that !wc.",
    "Last five. Lock in, finish the thought, prep the word count.",
    "Five minutes remaining. No more stalling. Get the words out.",
    "Clock’s almost dead. Five minutes. Make them count and stand by for !wc.",
    "Five left. Push the last of it and be ready to report.",
    "Final five. Don’t choke now. Finish and prep !wc.",
    "Five minutes. Bleed the last words out and stand ready.",
    "Last stretch. Five minutes. Don’t waste them."
  ],
  sprint_end_empty: [
    "Sprint over. Zero words from anyone. Embarrassing. Try harder next time.",
    "Timer hit zero and the log is empty. Pathetic group performance.",
    "Sprint ended with nothing. Silence is loud and unflattering right now.",
    "No one logged a single word. That’s a special kind of failure.",
    "Empty sprint. You all just sat there. Weak.",
    "Zero across the board. I’m not impressed. Do better.",
    "Nothing. Absolute nothing. Disappointing.",
    "Empty. You wasted the window. Fix it next time."
  ],
  sprint_end_win: [
    "Sprint closed. {totalWords} words from {participantCount} of you. Not bad at all.",
    "Timer’s done. Group pulled {totalWords} across {participantCount} writers. Solid work.",
    "Sprint complete. {totalWords} total from {participantCount} warm bodies. Keep that energy.",
    "Done. {totalWords} words banked by {participantCount} participants. You actually showed up.",
    "Sprint finished. {totalWords} from {participantCount}. You earned the praise this time.",
    "Group total: {totalWords} from {participantCount}. Filthy little collective win.",
    "You managed {totalWords} between {participantCount}. Good. Stay useful.",
    "Sprint ends on {totalWords} from {participantCount}. I’m almost proud."
  ],
  cancel_early: [
    "Sprint cancelled before it even started. Cute. Don’t tease the group next time.",
    "Called off immediately. Weak. Next time mean it when you start one.",
    "Cancelled right out of the gate. Save the drama for the page.",
    "Early cancel. You got cold feet already? Pathetic.",
    "Aborted before the first word. Don’t start what you won’t finish.",
    "Cancelled early. Soft. Don’t waste my time like that again."
  ],
  cancel_late: [
    "Sprint cancelled mid-way. Save whatever you wrote with !log before it vanishes.",
    "Called off halfway. Log your words now or lose them. Don’t be stupid.",
    "Mid-sprint cancel. Hit !log with whatever you’ve got before it’s gone.",
    "Cancelled late. Don’t let the words die. Use !log right now.",
    "Halfway abort. Save the work with !log or it never happened.",
    "Late cancel. Log it or lose it. Your choice."
  ],
  duel_start: [
    "1v1 duel live for {duration} minutes. One of you is going to lose. Write.",
    "Duel started. {duration} minutes. Prove who’s hungrier.",
    "{duration}-minute duel is on. No mercy, just word counts.",
    "Head-to-head for {duration}. Let’s see who actually performs.",
    "Duel clock running for {duration}. One of you is getting owned.",
    "{duration} minutes. Make the other one regret accepting.",
    "Duel live for {duration}. Someone’s about to get used.",
    "{duration} minutes of pure competition. Don’t choke."
  ],
  duel_tie: [
    "Exact tie. Neither of you could finish the other. Cute.",
    "Dead even. You’re both the same amount of competitive and needy.",
    "Perfect tie. No winner, just two writers who matched each other’s energy.",
    "Tied. Neither of you dominated. Try harder next time.",
    "Even score. You’re both equally desperate. Adorable.",
    "Tie. No one got owned. Disappointing."
  ],
  duel_close: [
    "Won by only {margin} words. That was uncomfortably close. Enjoy the sweat.",
    "Margin of {margin}. Almost a draw. You barely earned it.",
    "Squeaked out by {margin} words. Heartbeat finish. Filthy little victory.",
    "Close win by {margin}. You almost lost. Don’t get cocky.",
    "Only {margin} words apart. That was messy and hot.",
    "Barely {margin}. You got lucky. Next time dominate properly."
  ],
  duel_clean: [
    "Clean win by {margin} words. You handled business without drama.",
    "Took it by {margin}. Solid, decisive, and a little mean. Good.",
    "Margin of {margin}. Clear victory. The other one just wasn’t enough today.",
    "Clean {margin}-word win. You made it look easy. Hot.",
    "Decisive by {margin}. No questions left. You owned it.",
    "Clean {margin}. You used them. Good."
  ],
  duel_blowout: [
    "Absolute blowout. {margin} words difference. You demolished them.",
    "Won by {margin}. That wasn’t a duel, that was a public service announcement.",
    "Margin of {margin}. Embarrassing for them, hot for you. Keep that energy.",
    "You crushed them by {margin}. Brutal and beautiful.",
    "Blowout of {margin} words. They never stood a chance against you.",
    "You destroyed them by {margin}. Filthy dominance. Keep it."
  ],
  fish_cast: [
    "Line’s in the water. Someone bite with !bite if you’re brave enough.",
    "Fishing challenge cast. Who’s hungry enough to take the bait?",
    "Challenge dropped. Type !bite if you want to get caught.",
    "Hook is set. !bite if you’re ready to get reeled in.",
    "Casting. Who’s the first to bite and risk it?",
    "Line out. Bite if you want to get used."
  ],
  fish_bite: [
    "They bit. Challenge accepted. Now go make it hurt.",
    "Bite registered. The hook is set. Write like you mean it.",
    "Accepted. No backing out now. Show them what you’ve got.",
    "They took the bait. Time to pull hard.",
    "Bite confirmed. Now perform or get embarrassed.",
    "They bit. Now own them."
  ],
  pomo_start: [
    "Pomodoro session live. {rounds} rounds. Focus up and earn every break.",
    "{rounds} pomodoros queued. Time to work in dirty little bursts.",
    "Multi-round pomodoro started: {rounds}. Stay locked in.",
    "{rounds} rounds of focused filth. Don’t break early.",
    "Pomodoro train of {rounds}. Ride it all the way.",
    "{rounds} rounds. Stay owned for the full set."
  ],
  goal_crush: [
    "Personal goal crushed. You actually did the thing. Disgustingly proud of you.",
    "Goal completed. Look at you keeping promises to yourself. Hot.",
    "You hit the target. No excuses, just delivery. Good little writer.",
    "Goal smashed. You earned every filthy bit of praise for this.",
    "Target hit. You’re learning how to finish what you start. Keep it up.",
    "You finished it. Good girl. I’m proud of this version of you."
  ]
};

const SPICY_COMBO_BANKS = {
  log_tiny: {
    openers: [
      "Only {words} this time —",
      "Tiny little {words} logged —",
      "Barely {words} on the board —",
      "Such a small drop of {words} —",
      "Weak haul of {words} —",
      "Just {words}? Adorable —",
      "Pathetic {words} today —",
      "A cute little {words} —",
      "Almost nothing at {words} —",
      "Sad little {words} —",
      "Barely a whisper of {words} —",
      "Tiny load of {words} —",
      "Weak little drip of {words} —",
      "Needy and underwhelming {words} —"
    ],
    closers: [
      "still counts, needy thing.",
      "I’ll take it anyway.",
      "at least you showed up.",
      "keep the streak breathing.",
      "don’t stop now, slut.",
      "better than nothing, I guess.",
      "you’re still useful.",
      "day continues because of this.",
      "even the weak ones get credit.",
      "crawl harder next time.",
      "I’m watching that streak.",
      "don’t get shy on me.",
      "you’re lucky I’m keeping you.",
      "edge harder next time."
    ]
  },
  log_steady: {
    openers: [
      "Solid {words} again —",
      "Steady {words} on the log —",
      "Clean {words} delivered —",
      "Reliable {words} today —",
      "Quiet {words} put in —",
      "Consistent {words} again —",
      "Decent {words} without drama —",
      "Middle-weight {words} logged —",
      "Another steady {words} —",
      "No-flash {words} today —",
      "Reliable little {words} —",
      "Quietly productive {words} —",
      "Consistent and owned {words} —",
      "Steady little machine {words} —"
    ],
    closers: [
      "you’re doing the work.",
      "that’s the good kind of boring.",
      "keep showing up like this.",
      "I notice the effort.",
      "filthy little consistency.",
      "don’t get soft now.",
      "this is how streaks survive.",
      "proud of the quiet grind.",
      "you’re training yourself well.",
      "stay this reliable for me.",
      "the quiet ones last longest.",
      "I like this version of you.",
      "you’re becoming useful.",
      "keep feeding me like this."
    ]
  },
  log_strong: {
    openers: [
      "Strong {words} dropped —",
      "Real volume with {words} —",
      "Proper {words} today —",
      "You actually delivered {words} —",
      "Heavy {words} on the board —",
      "Impressive {words} logged —",
      "Clean hard {words} —",
      "Big productive {words} —",
      "Solid force of {words} —",
      "You pushed out {words} —",
      "Real work at {words} —",
      "Strong and filthy {words} —",
      "Hard and owned {words} —",
      "You performed with {words} —"
    ],
    closers: [
      "now that’s more like it.",
      "you’re starting to look dangerous.",
      "keep that energy going.",
      "I can work with this version of you.",
      "filthy and effective.",
      "don’t coast after this.",
      "that’s how you earn praise.",
      "good little writing machine.",
      "you’re finally producing.",
      "keep feeding me numbers like this.",
      "proud and still calling you a slut.",
      "this is the version I like.",
      "you’re earning the right to be mine.",
      "stay this useful."
    ]
  },
  log_monster: {
    openers: [
      "Monster {words} dumped —",
      "Insane {words} session —",
      "Absolute unit of {words} —",
      "You just unleashed {words} —",
      "Unhinged {words} logged —",
      "Disgusting volume of {words} —",
      "Broken {words} numbers —",
      "Filthy monster haul of {words} —",
      "You went feral with {words} —",
      "Unholy {words} dropped —",
      "Savage {words} session —",
      "You annihilated with {words} —",
      "You lost control with {words} —",
      "Feral and ruined {words} —"
    ],
    closers: [
      "you’re unwell in the best way.",
      "everyone else looks soft now.",
      "keep breaking like this.",
      "I love this version of you.",
      "don’t ever go quiet after this.",
      "that’s public service writing.",
      "you earned every filthy compliment.",
      "stay this dangerous.",
      "you’re possessed and I respect it.",
      "keep being this broken for me.",
      "that’s not writing, that’s ownership.",
      "I’m proud and slightly worried.",
      "you’re ruined in the best way.",
      "stay this feral under me."
    ]
  },
  log_night: {
    openers: [
      "Late-night {words} again —",
      "Midnight {words} logged —",
      "Writing in the dark for {words} —",
      "Nocturnal {words} dropped —",
      "Desperate late {words} —",
      "Still going at this hour with {words} —",
      "Night-shift {words} —",
      "Can’t-sleep {words} session —",
      "Dark-hour {words} —",
      "Restless {words} at this time —",
      "Night-owl {words} —",
      "Late and needy with {words} —",
      "Aching late-night {words} —",
      "Owned in the dark with {words} —"
    ],
    closers: [
      "you belong to the keyboard right now.",
      "pathetic and productive. perfect.",
      "stay up and keep delivering.",
      "the needy ones write at this hour.",
      "don’t stop until you’re empty.",
      "this is the hot kind of insomnia.",
      "I see you, night freak.",
      "earn that sleep later.",
      "the quiet hours suit you.",
      "keep feeding that late hunger.",
      "you’re too restless to quit.",
      "I like you like this.",
      "you’re mine when the lights are out.",
      "stay up and stay useful."
    ]
  },
  log_morning: {
    openers: [
      "Early {words} already —",
      "Sunrise {words} logged —",
      "Morning haul of {words} —",
      "First-light {words} —",
      "Ambitious morning {words} —",
      "Up and writing {words} —",
      "Day hasn’t started and you’ve got {words} —",
      "Early bird {words} dropped —",
      "Dawn {words} already in —",
      "First thing {words} —",
      "Morning ambition at {words} —",
      "Early and already producing {words} —",
      "Owned before sunrise with {words} —",
      "Morning and already giving me {words} —"
    ],
    closers: [
      "you’re already ahead. filthy.",
      "most people are still asleep.",
      "keep that morning violence going.",
      "ambitious little slut.",
      "the day belongs to you already.",
      "don’t waste the head start.",
      "I like this version of you.",
      "start every day like this.",
      "you’re training yourself hard.",
      "most of them are still soft.",
      "earn the rest of the day.",
      "good girl for starting early.",
      "you woke up already owned.",
      "keep starting the day on your knees."
    ]
  },
  sprint_start: {
    openers: [
      "Sprint is live for {duration} minutes —",
      "{duration}-minute window just opened —",
      "Clock’s running for {duration} —",
      "Sprint started, {duration} on the clock —",
      "{duration} minutes of pure pressure —",
      "Timer set for {duration} —",
      "Writing window open: {duration} minutes —",
      "Go time for {duration} —",
      "{duration} minutes of no excuses —",
      "Pressure on for {duration} —",
      "Sprint clock live at {duration} —",
      "{duration} minutes. Move —",
      "{duration} minutes of ownership —",
      "Clock owns you for {duration} —"
    ],
    closers: [
      "earn every word.",
      "no excuses, just output.",
      "perform or get left behind.",
      "show me what that keyboard is for.",
      "write dirty and fast.",
      "don’t waste the window.",
      "time to prove it.",
      "move, writing whores.",
      "make the minutes count.",
      "no holding back now.",
      "prove you can take the pressure.",
      "get to work.",
      "write like you belong to it.",
      "make them count or get exposed."
    ]
  },
  sprint_end_win: {
    openers: [
      "Sprint closed with {totalWords} total —",
      "Timer’s done, {totalWords} words banked —",
      "Group pulled {totalWords} —",
      "Sprint finished at {totalWords} —",
      "Final tally: {totalWords} —",
      "You all managed {totalWords} —",
      "Session ends with {totalWords} —",
      "Word count locked at {totalWords} —",
      "Collective {totalWords} secured —",
      "Group total hits {totalWords} —",
      "You banked {totalWords} together —",
      "Sprint ends on {totalWords} —",
      "You performed for {totalWords} —",
      "Collective filth of {totalWords} —"
    ],
    closers: [
      "not bad at all.",
      "you actually showed up.",
      "keep that energy for next time.",
      "solid group performance.",
      "that’s how you do it.",
      "proud of the collective filth.",
      "don’t go soft after this.",
      "good work, the lot of you.",
      "you earned the praise this round.",
      "filthy little team effort.",
      "stay this useful next sprint.",
      "I’m almost impressed.",
      "you earned the right to be proud.",
      "keep feeding the collective."
    ]
  },
  duel_start: {
    openers: [
      "1v1 duel is live —",
      "Head-to-head just started —",
      "Duel clock is running —",
      "It’s on. One of you loses —",
      "Writing duel engaged —",
      "No mercy match started —",
      "Face-off begins now —",
      "Prove who’s hungrier —",
      "Duel is live. Write —",
      "One of you is getting owned —",
      "Head-to-head pressure on —",
      "Time to settle it —",
      "Someone’s about to get used —",
      "Duel owns both of you now —"
    ],
    closers: [
      "write like it matters.",
      "one of you is going down.",
      "no holding back.",
      "show the difference.",
      "make it hurt.",
      "earn the win.",
      "don’t choke.",
      "perform or get exposed.",
      "make the other one regret it.",
      "no soft plays allowed.",
      "prove the hunger.",
      "someone’s about to lose.",
      "write like you mean to own them.",
      "make them feel it."
    ]
  },
  duel_clean: {
    openers: [
      "Clean win delivered —",
      "You took it clean —",
      "Decisive victory locked —",
      "Clear margin, no drama —",
      "Solid win in the books —",
      "You handled business —",
      "No contest in the end —",
      "Clean and clinical finish —",
      "You owned it cleanly —",
      "Decisive and cold —",
      "No questions left after that —",
      "Clean dominance shown —",
      "You used them cleanly —",
      "Cold and complete win —"
    ],
    closers: [
      "that’s how it’s done.",
      "the other one just wasn’t enough.",
      "enjoy the quiet dominance.",
      "no need to gloat… but you can.",
      "filthy little victory.",
      "keep that edge sharp.",
      "you earned every bit of it.",
      "next one won’t be this easy.",
      "you made it look easy.",
      "cold and effective. hot.",
      "they never stood a real chance.",
      "stay this clinical.",
      "you owned them properly.",
      "keep using them like that."
    ]
  }
};

const VIBE_POOLS = {
    sassy: { standalone: STANDALONE, combos: COMBO_BANKS },
    spicy: { standalone: SPICY_STANDALONE, combos: SPICY_COMBO_BANKS }
};

// ── Core Picker (Combines Standalone + Compositional Combos Without Repeats) ─
function pickFromBucket(groupId, bucket, vars = {}, mode = 'sassy') {
    const pool = VIBE_POOLS[mode] || VIBE_POOLS.sassy;
    const direct = pool.standalone[bucket] || STANDALONE[bucket] || [];
    const combo = pool.combos[bucket] || (pool === VIBE_POOLS.sassy ? COMBO_BANKS[bucket] : null);
    const comboCount = combo ? combo.openers.length * combo.closers.length : 0;
    const total = direct.length + comboCount;
    if (total === 0) return '';

    const idx = pickIndex(`${groupId || 'global'}::${mode}::${bucket}`, total);
    let raw;
    if (idx < direct.length) {
        raw = direct[idx];
    } else {
        const cIdx = idx - direct.length;
        const oIdx = Math.floor(cIdx / combo.closers.length);
        const clIdx = cIdx % combo.closers.length;
        raw = `${combo.openers[oIdx].replace(/\s*—$/, ' —')} ${combo.closers[clIdx]}`;
    }
    return interpolate(raw, vars);
}

// ── Context-Aware Public Helpers ─────────────────────────────────────────────
function getLagosHour() {
    return new Date(Date.now() + 3600000).getUTCHours();
}

async function getLogRemark(groupId, { words = 0, streak = 0 } = {}) {
    const mode = await getVibeMode(groupId);
    if (mode === 'off') return '';
    const hour = getLagosHour();
    const wFormatted = Number(words || 0).toLocaleString();
    const vars = { words: wFormatted, streak };

    // Priority 1: Special streak milestones (30% chance on hot streaks, 45% on Day 1 comeback)
    if (streak === 1 && words > 0 && Math.random() < 0.45) {
        return pickFromBucket(groupId, 'streak_comeback', vars, mode);
    }
    if ([7, 14, 21, 30, 50, 75, 100, 150, 200, 365].includes(streak)) {
        return pickFromBucket(groupId, 'streak_hot', vars, mode);
    }

    // Priority 2: Time-of-day flair (55% chance during late night or early morning)
    if ((hour >= 23 || hour < 5) && Math.random() < 0.55) {
        return pickFromBucket(groupId, 'log_night', vars, mode);
    }
    if (hour >= 5 && hour < 9 && Math.random() < 0.5) {
        return pickFromBucket(groupId, 'log_morning', vars, mode);
    }

    // Priority 3: Word-count tier
    if (words >= 3000) return pickFromBucket(groupId, 'log_monster', vars, mode);
    if (words >= 1000) return pickFromBucket(groupId, 'log_strong', vars, mode);
    if (words >= 150)  return pickFromBucket(groupId, 'log_steady', vars, mode);
    return pickFromBucket(groupId, 'log_tiny', vars, mode);
}

async function getSprintStartRemark(groupId, { duration = 15 } = {}) {
    const mode = await getVibeMode(groupId);
    if (mode === 'off') return '';
    return pickFromBucket(groupId, 'sprint_start', { duration }, mode);
}

async function getSprintWarningRemark(groupId) {
    const mode = await getVibeMode(groupId);
    if (mode === 'off') return '';
    return pickFromBucket(groupId, 'sprint_warning', {}, mode);
}

async function getSprintEndRemark(groupId, { participantCount = 0, totalWords = 0 } = {}) {
    const mode = await getVibeMode(groupId);
    if (mode === 'off') return '';
    if (participantCount === 0) return pickFromBucket(groupId, 'sprint_end_empty', {}, mode);
    return pickFromBucket(groupId, 'sprint_end_win', {
        participantCount,
        totalWords: Number(totalWords || 0).toLocaleString()
    }, mode);
}

async function getCancelRemark(groupId, { isEarly = false } = {}) {
    const mode = await getVibeMode(groupId);
    if (mode === 'off') return '';
    return pickFromBucket(groupId, isEarly ? 'cancel_early' : 'cancel_late', {}, mode);
}

async function getDuelStartRemark(groupId, { duration = 15 } = {}) {
    const mode = await getVibeMode(groupId);
    if (mode === 'off') return '';
    return pickFromBucket(groupId, 'duel_start', { duration }, mode);
}

async function getDuelResultRemark(groupId, { isTie = false, margin = 0 } = {}) {
    const mode = await getVibeMode(groupId);
    if (mode === 'off') return '';
    const mStr = Number(margin || 0).toLocaleString();
    if (isTie) return pickFromBucket(groupId, 'duel_tie', {}, mode);
    if (margin > 0 && margin <= 50) return pickFromBucket(groupId, 'duel_close', { margin: mStr }, mode);
    if (margin >= 500) return pickFromBucket(groupId, 'duel_blowout', { margin: mStr }, mode);
    return pickFromBucket(groupId, 'duel_clean', { margin: mStr }, mode);
}

async function getFishCastRemark(groupId) {
    const mode = await getVibeMode(groupId);
    if (mode === 'off') return '';
    return pickFromBucket(groupId, 'fish_cast', {}, mode);
}

async function getFishBiteRemark(groupId) {
    const mode = await getVibeMode(groupId);
    if (mode === 'off') return '';
    return pickFromBucket(groupId, 'fish_bite', {}, mode);
}

async function getPomoStartRemark(groupId, { rounds = 4 } = {}) {
    const mode = await getVibeMode(groupId);
    if (mode === 'off') return '';
    return pickFromBucket(groupId, 'pomo_start', { rounds }, mode);
}

async function getGoalCrushRemark(groupId) {
    const mode = await getVibeMode(groupId);
    if (mode === 'off') return '';
    return pickFromBucket(groupId, 'goal_crush', {}, mode);
}

function getPoolStats() {
    const calc = (pool) => {
        let standaloneTotal = 0;
        let comboTotal = 0;
        for (const arr of Object.values(pool.standalone)) standaloneTotal += arr.length;
        for (const c of Object.values(pool.combos)) comboTotal += c.openers.length * c.closers.length;
        return {
            buckets: Object.keys(pool.standalone).length,
            standaloneTotal,
            comboTotal,
            total: standaloneTotal + comboTotal
        };
    };
    const sassy = calc(VIBE_POOLS.sassy);
    const spicy = calc(VIBE_POOLS.spicy);
    return {
        buckets: sassy.buckets,
        sassy,
        spicy,
        standaloneTotal: sassy.standaloneTotal + spicy.standaloneTotal,
        comboTotal: sassy.comboTotal + spicy.comboTotal,
        grandTotal: sassy.total + spicy.total
    };
}

module.exports = {
    VIBE_MODES,
    getVibeMode,
    setVibeMode,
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
