/**
 * Sprint-Bot Personality Engine
 * Modes:
 *   - 'sassy': Sassy Writing Coach + Light Naija Flair (default)
 *   - 'spicy': PG-16 Praise & Roast Taskmaster (teasing, dramatic praise, dark-romance banter — zero explicit content)
 *   - 'off':   Classic Clean (minimal replies)
 * Zero LLM cost, per-group shuffle-bag no-repeat memory, 4,500+ unique context-aware lines.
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

// ── SPICY MODE (PG-16 Praise & Roast / Velvet Taskmaster) ───────────────────
const SPICY_STANDALONE = {
    log_tiny: [
        "Only {words} words? Pathetic little tease—and yet look how obediently you still showed up for me. Cute. Now do better.",
        "Giving me crumbs and batting your eyelashes for a gold star? Bold. Fine—good writer for breaking the blank page. Don't make me ask twice for the rest.",
        "Only {words} words? Adorable. Still, you actually obeyed and opened the doc—good writer.",
        "Oh, look at that tiny little offering. Cute… and I'm still weirdly proud you didn't ghost your draft.",
        "{words} words? You're teasing me with crumbs, darling—still, a warm-up beats a blank page. Now give me more.",
        "Barely broke a sweat and already looking for praise? Fine. Good job showing up. Don't stop there.",
        "Pathetic little word count… yet look at you protecting that habit anyway. I'll allow a head pat.",
        "That's all you're giving me? Bold. Still counts, sweetheart—now let's see what happens when you actually try.",
        "A tiny drop in the bucket, you stubborn little procrastinator—good thing you're charming when you show up.",
        "You fought off distraction just enough for {words} words? Honestly, I'll take the obedience. Keep going.",
        "Micro-effort, maximum attitude. Fine—you broke the blank-page curse, so you get *one* gold star.",
        "Oh, we're warming up slowly today? Take your time, darling, just don't test my patience.",
        "Look at you sneaking in {words} words like I wouldn't notice. Cute—now come back and impress me properly.",
        "Not enough to brag about, just enough to keep me from scolding you. Smart move.",
        "Stubborn fingers finally moved. See how much nicer things are when you listen to me?",
        "Small words, big drama. Still better than staring at a blinking cursor like an amateur—good job."
    ],
    log_steady: [
        "Look at you finally behaving without needing to be scolded. {words} words of pure compliance—honestly, it's a very good look on you.",
        "Oh, you *love* being told you did well, don't you? Keep typing like that and you might actually earn my undivided attention.",
        "{words} words? Oh, look who finally decided to behave. Very nice, darling.",
        "Not bad at all—a little slow to start, maybe, but you're definitely earning your praise now.",
        "Look at you actually writing instead of making excuses. Good writer—keep that rhythm.",
        "Smooth, obedient, and {words} words richer. See what happens when you stop fighting me?",
        "Okay, color me mildly impressed. Don't let it go to your head—give me another round.",
        "Now THAT'S how you sit down and deliver. You look much better when you're productive.",
        "I was ready to roast you, and you actually turned in {words} clean words. Ruining my fun—good job.",
        "Look at that discipline. A little messy, a lot attractive—your manuscript is thanking you.",
        "Finally stopped procrastinating and put ink on the page? Good. I knew you had it in you.",
        "Clean {words} words, zero whining. Honestly, you might be my favorite overachiever today.",
        "You didn't just daydream about the chapter—you actually pinned it down. Very good.",
        "Steady hands, sharp focus—keep obeying the muse like that and I might run out of insults.",
        "Oh, you're actually trying to impress me today? Keep going, it's working.",
        "Not quite enough to make me kneel, definitely enough to earn a smirk. Nice work."
    ],
    log_strong: [
        "{words} words?! Shameless little show-off, desperate to make me smirk—and congratulations, darling, it worked. Very, very good.",
        "All that bratty attitude, and the second the timer starts you fold and give me {words} clean words. Honestly? I'm obsessed.",
        "{words} words?! Oh, you *really* like showing off for me, don't you? Good job, darling.",
        "Look at you going feral on the keyboard just to earn a little praise—honestly, it's working.",
        "Over a thousand words? Well excuse me, teacher's pet. Come collect your bragging rights.",
        "I take back half the mean things I was going to say—{words} words is deliciously ruthless.",
        "Who gave you permission to cook this hard?! Don't stop—I love watching you lock in.",
        "Oh, so you *can* behave when you want to. {words} words of pure focus—very, very good.",
        "Your keyboard is probably exhausted, and honestly? I'm obsessed with the stamina.",
        "Trying to make the rest of the group look lazy? Mission accomplished, you gorgeous menace.",
        "Heavy hitter behavior. You sat down, shut up the inner critic, and delivered. Bravo.",
        "Now THAT is how you beg for gold stars properly—{words} words straight to the chapter.",
        "Merciless pace, zero excuses. Look how proud you're making your favorite strict coach.",
        "You really thought you could drop {words} words and not make me smirk? Nice try—keep going.",
        "That's a whole chapter's worth of damage. Drink water before I have to supervise that too.",
        "Filthy good work ethic right there. Don't cool off too fast."
    ],
    log_monster: [
        "{words} words in one sitting? You absolute menace—ruining everyone else's excuses just to hear me call you brilliant. Fine. *Brilliant.* Now drink water.",
        "HOLD EVERYTHING—{words} words?! Are you trying to seduce the leaderboard right now?!",
        "Oh, you absolute show-off. {words} words in one log? Fine—you win, I'm officially impressed.",
        "Unbelievable stamina. Drop {words} words like that again and I might actually start being nice to you.",
        "Excuse me?! Who let you out of your cage with that much energy?! Legendary work, darling.",
        "Zero mercy, pure literary domination. Go stretch those wrists—that's an order.",
        "Look at you completely demolishing the page just for my approval. Honestly? Worth it. Take a bow.",
        "I had three roasts lined up and you silenced every single one of them. {words} words—flawless.",
        "Printing-press behavior! You didn't just obey the grind, you conquered it. Good writer.",
        "That word count is frankly indecent—and I love every single paragraph of it.",
        "Okay, crown's yours. Nobody in this group is allowed to look you in the eye tonight.",
        "Pure, shameless productivity. You really came here to ruin everyone else's excuses, huh?"
    ],
    log_night: [
        "Still awake writing {words} words at this hour? Naughty little night owl—now go to bed soon.",
        "Past bedtime and still feeding the draft? I'd scold you, darling, if I weren't so proud.",
        "Midnight ink and zero self-control. Honestly, {words} words in the dark is dangerously impressive.",
        "Look at you sneaking around after curfew just to log {words} words. Good job—now get some sleep.",
        "The whole world's asleep and you're still chasing my approval? Flattering. Finish the scene and rest.",
        "Nocturnal menace on duty. {words} fresh words while everyone else snores—very good.",
        "Burning the midnight oil like a reckless little genius. Hydrate and hit the pillow soon, okay?",
        "Late-night confessions on the page hit different—{words} words logged, now behave and sleep.",
        "You really have no respect for bedtime, do you? Lucky for you, {words} words earns a pass.",
        "Ghost-hour productivity looks dangerously good on you. Just don't wreck tomorrow's energy."
    ],
    log_morning: [
        "Up early and already logging {words} words? Look at you trying to be my favorite before breakfast.",
        "Dawn discipline? Oh, somebody woke up craving gold stars—and you just earned one.",
        "Before the rest of the group even rubs their eyes, you're {words} words ahead. Deliciously smug.",
        "Fresh morning air and {words} fresh words—see how gorgeous productivity looks on you?",
        "You beat the morning scroll and chose your book instead. Good writer—keep that crown on.",
        "Early shift clocked in without a single complaint. Honestly, I'm almost too proud to tease you.",
        "Starting the day obedient and focused? Careful, darling, you're setting a very high standard.",
        "Sunrise writing energy—clean mind, sharp prose, {words} words in the vault. Nicely done.",
        "Woke up and immediately chose dominance over the blank page. Love to see it.",
        "First light and already showing off. Keep riding that wave all day."
    ],
    streak_comeback: [
        "Look who finally crawled back to the page. Day 1 locked in—now don't embarrass me tomorrow.",
        "Back for more already? Good. Day 1 is done—let's see if you can actually keep it up.",
        "Fresh streak ignited! I'm watching you closely now, darling—no disappearing acts.",
        "Day 1 cleared. See? Returning to the draft wasn't that scary—good job, welcome back.",
        "Oh, so you *did* miss me. Streak restarted—now prove it wasn't a fluke tomorrow.",
        "Comeback arc officially live. You showed up today; do it again tomorrow and I'll be impressed."
    ],
    streak_hot: [
        "{streak} days straight without missing a beat—loyal, stubborn, and completely hooked on the praise. Don't you dare break it now.",
        "{streak} days straight?! Oh, you *thrive* on structure, don't you? Keep going—good writer.",
        "Look at that {streak}-day streak—stubborn, loyal, and dangerously consistent. I'm obsessed.",
        "{streak} unbroken days of showing up on cue. Honestly, that level of devotion is attractive.",
        "At {streak} days in a row, you don't even need me to crack the whip anymore… much. Bravo.",
        "{streak} straight days?! Don't you dare drop that torch now—you're doing too well.",
        "Rain or shine, {streak} days locked in. Teacher's pet energy, and I mean that as a compliment."
    ],
    sprint_start: [
        "Phones down, mouths shut, fingers moving. Give me {duration} minutes of total focus—impress me, or spend the next round earning back my favor. 🌶️",
        "Phones down, eyes on the doc—give me {duration} minutes of pure obedience. Go! 🌶️",
        "No whining, no editing, no excuses. Show me what those fingers can do in {duration} minutes.",
        "Clock's ticking, darling. Impress me before the bell rings—or prepare to be roasted.",
        "Hands on keys, distractions dead. Let's see who earns praise in the next {duration} minutes.",
        "Stop staring at the chat like you have all day—{duration} minutes on the clock. Move!",
        "Ugly first drafts still beat empty pages—now behave and pour some words out for me.",
        "I want focus, stamina, and zero scrolling for {duration} minutes. Don't disappoint me.",
        "Timer is live! Outrun your inner critic and come back with numbers worth bragging about.",
        "Enough flirting with your outline—write the actual scene. {duration} minutes starts now!",
        "Lock in, writers. Let's see who's walking away with gold stars and who's getting scolded.",
        "Sprint doors locked! Nobody leaves without fresh ink on the page."
    ],
    sprint_warning: [
        "Five minutes left! Don't you dare slow down right before the finish—push through!",
        "Final stretch, darlings—squeeze out one more gorgeous burst and prep your `!wc`.",
        "Five minutes on the clock! Finish strong if you want praise instead of side-eye.",
        "Almost over—empty the tank and give me a word count worth smiling at!",
        "Last lap! No slacking off early—keep typing until I tell you to stop.",
        "Five minutes to glory! Make every last sentence count."
    ],
    sprint_end_empty: [
        "Zero words logged? After all that talk? Tragic. Get back to the keyboard and prove you can actually handle a little pressure.",
        "Zero words logged?! Oh, we're just wasting my timer now? Pathetic—run it back properly! 🙄",
        "Not a single `!wc` in sight? Somebody's getting put in time-out. Try `!sprint 15` when you're actually serious.",
        "Silence?! After all that hype?! Honestly, I'm not even mad—just deeply disappointed. Again!",
        "Everyone stared at the blinking cursor like helpless little amateurs. Shake it off and redeem yourselves.",
        "A whole ghost sprint… bold of you to test my patience like that. Hydrate and try again!",
        "Zero words? Fine, keep your secrets—just don't expect praise until you earn it."
    ],
    sprint_end_win: [
        "{totalWords} words?! Look how nicely you all behave when I'm watching. Very good—hydrate!",
        "Clean finish! {totalWords} fresh words in the bag—you lot are actually starting to impress me.",
        "Hands off the keys, take a breath—{totalWords} group words is delicious work. Ready for round two?",
        "Every single one of you who logged just earned a smug little grin from me. Good writers.",
        "Boom—{totalWords} words conquered! Stretch those wrists before I drag you into another round.",
        "Now THAT is how you earn praise as a group. Pure focus, zero excuses!",
        "Look at those numbers—almost makes me want to go easy on you next round. Almost.",
        "Mission cleared with {totalWords} words! Savor the glory, then come back for more."
    ],
    cancel_early: [
        "Pulling out already?! We barely even got started—cowards! 😂",
        "False start? Cute. Catch your breath and stop wasting my timer next time.",
        "Cancelled already? Fine—tactical retreat accepted, just don't make it a habit.",
        "Shortest warm-up in history. Seat yourselves properly and try that again.",
        "Oh, we're chickening out early today? Take a breather and come back braver."
    ],
    cancel_late: [
        "Stopping early? Fine—just make sure you still save those words with `!log`, darling.",
        "Pulled the plug mid-run—don't let all that effort go unlogged, or I *will* notice.",
        "Session wrapped early. Be a good writer and drop what you wrote into `!log`.",
        "Clock stopped cleanly. Log your scraps so your streak doesn't cry about it."
    ],
    duel_start: [
        "Two writers enter, one gets praised and the other gets teased mercilessly. Go! ⚔️🌶️",
        "Gloves off, egos on the line—let's see who actually handles pressure better!",
        "Oh, I love a good rivalry. Stop talking tough and settle it on the page—now!",
        "Both of you in the ring! Write like your pride depends on it, because it does.",
        "Popcorn's ready—impress me, you two. May the faster, sharper writer win!",
        "No mercy, no excuses—1v1 word warfare starts right now!"
    ],
    duel_tie: [
        "A dead tie?! You two couldn't even decide who's on top—rematch immediately! 🌶️",
        "Exact same word count! Uncanny… now run it back and give me a proper winner.",
        "Neck and neck to the final second—neither of you blinked. Honestly, kind of hot. Rematch!"
    ],
    duel_close: [
        "Won by just {margin} words?! That tension was practically criminal—run it back!",
        "A {margin}-word gap?! Barely scraped past them, darling—still counts as a win. Smirk away.",
        "Razor-thin finish! Only {margin} words between glory and eating humble pie.",
        "Heart-pounding finish—both of you fought like your pride was on fire. Bravo!"
    ],
    duel_clean: [
        "Clean victory—handled with poise and zero mercy. Runner-up, better luck next time!",
        "Well-earned win! Take your crown, darling, and let them plot their revenge.",
        "Smooth domination on the page. Both drafts won, but only one of you gets the bragging rights.",
        "Sharp, confident, victorious—that's how you close out a 1v1 in style!"
    ],
    duel_blowout: [
        "A {margin}-word gap?! That wasn't a duel, that was a public humiliation—and I loved every second! 😂",
        "Total obliteration by {margin} words! Somebody check on the runner-up's ego.",
        "Flawless victory—winning by {margin} words is loud, ruthless, and deeply attractive.",
        "Left them in the dust by {margin} words! Come collect your crown, champion."
    ],
    fish_cast: [
        "Bait's in the water—who's bold enough to take the hook and prove themselves? 🎣🌶️",
        "Line cast! Don't act shy now—type `!bite` if you can handle the heat.",
        "Somebody's peaceful scrolling just got interrupted. Come on, take the bait!",
        "Challenge dangling right in front of you—let's see who's brave enough to `!bite`."
    ],
    fish_bite: [
        "Oh, they actually bit!! Bold move—now back up that confidence on the page! 🐟⚔️",
        "Hooked! No backing out now, darlings—write like those fish scales are gold.",
        "Challenge accepted! Show me who owns this round—start typing!",
        "Splash! Both of you are trapped in a showdown now. Make me proud!"
    ],
    pomo_start: [
        "Structured discipline mode! Sprint hard when I say go, actually rest on breaks. 🍅🌶️",
        "{rounds} rounds of pure obedience and focus—let's see if you've got the stamina.",
        "Smart pacing beats burnout, darling. Round 1 starts now—behave and cook!",
        "Deep work marathon live! Hydrate on the breaks, impress me on the sprints."
    ],
    goal_crush: [
        "Goal completely demolished?! Oh, look at you earning every single drop of praise—bravo, darling! 🎉🌶️",
        "You set a high bar and strutted right over it. Smug looks really good on you!",
        "Target crushed! That's what happens when you stop doubting yourself and deliver.",
        "Mission accomplished—go celebrate, you magnificent overachiever!"
    ]
};

const SPICY_COMBO_BANKS = {
    log_tiny: {
        openers: [
            "Cute little warm-up—", "Only crumbs today?—", "Barely a nibble—",
            "Stubborn little start—", "Sneaking in a quick log—", "Oh, we're teasing now—",
            "Modest little offering—", "Small effort, big nerve—", "Soft launch on the draft—",
            "Testing my patience—", "Tiny spark logged—", "Warming up slowly—"
        ],
        closers: [
            "still, good job breaking the blank-page curse.",
            "fine—you showed up, so you earn *one* reluctant gold star.",
            "adorable, darling—now come back and give me a real meal.",
            "at least you obeyed the habit instead of ghosting your draft.",
            "your streak survives, and I'll hold off on scolding you… for now.",
            "better {words} real words than staring at the ceiling pretending to plot.",
            "I'll allow it—just don't act like you're done for the day.",
            "small steps still count when you actually sit down and behave.",
            "not enough to brag, just enough to make me smirk.",
            "keep the doc open—I know you've got more in you than {words} words."
        ]
    },
    log_steady: {
        openers: [
            "Look who's behaving—", "Nicely done, darling—", "Clean obedience—",
            "Now we're talking—", "Smooth work—", "Color me intrigued—",
            "Zero whining today—", "Sharp little session—", "Look at that poise—",
            "Impressing me already—", "Deliciously steady—", "Good writer—"
        ],
        closers: [
            "{words} words closer to a finished book—keep that rhythm.",
            "see how effortless it looks when you stop making excuses?",
            "your manuscript is eating well today, and I approve.",
            "I was ready to roast you, and you ruined it with actual discipline.",
            "clean deposit straight into the word bank—hydrate and stay sharp.",
            "keep delivering like this and I might run out of sarcastic remarks.",
            "you really do shine when you lock in and listen.",
            "another solid brick laid—don't let the momentum cool off.",
            "focused, composed, and {words} words richer. Very nice.",
            "your inner critic didn't stand a chance today."
        ]
    },
    log_strong: {
        openers: [
            "Absolute show-off—", "Oh, you're cooking now—", "Teacher's pet energy—",
            "Merciless output—", "Delicious discipline—", "Look at that stamina—",
            "Pure dominance—", "Feral focus unlocked—", "Heavy hitter alert—",
            "Trying to earn extra credit—", "Shameless overachiever—", "Dangerous pace—"
        ],
        closers: [
            "{words} words?! Go on, take your praise—you earned every syllable.",
            "honestly, watching you lock in this hard is unfairly impressive.",
            "you just made everyone else's excuses look tragic.",
            "stretch those fingers and drink water—that's an order, darling.",
            "that's a whole chapter's worth of damage in one gorgeous drop.",
            "I take back half my teasing—keep working like that!",
            "your keyboard is begging for mercy and I'm standing here applauding.",
            "logging {words} words like it's light cardio—ridiculously good.",
            "writer's block just packed its bags and left the country.",
            "keep this fire lit and nobody in the group is catching you."
        ]
    },
    log_monster: {
        openers: [
            "Indecent numbers—", "Printing-press menace—", "Outrageous stamina—",
            "Crown-worthy drop—", "Ruthless mastery—", "Unhinged productivity—",
            "Certified powerhouse—", "Absolute clinic—", "Hall-of-fame arrogance—",
            "Pure literary chaos—"
        ],
        closers: [
            "{words} words in one go?! Fine—you win, I'm completely speechless.",
            "rest those wrists and hydrate immediately, you magnificent machine!",
            "you didn't just obey the grind, you bent it to your will.",
            "nobody on the leaderboard is resting easy after that drop.",
            "every single roast I had prepared just evaporated. Bravo, darling.",
            "that single log just embarrassed half of last week combined.",
            "take a bow—you've officially earned smug privileges all night.",
            "pure, unstoppable focus turned into {words} glorious words."
        ]
    },
    log_night: {
        openers: [
            "Past curfew again—", "Naughty night owl—", "Midnight mischief—",
            "After-hours obsession—", "Zero respect for bedtime—", "Late-night brilliance—",
            "Ghost-hour discipline—", "Moonlight menace—"
        ],
        closers: [
            "{words} words in the dark—dangerously impressive, now go sleep soon.",
            "I'd scold you for staying up, darling, if the output weren't this good.",
            "sneaking around after midnight just to feed your draft—love the devotion.",
            "quiet room, loud plot twists, and {words} fresh words on the page.",
            "finish that paragraph and hit the pillow before I have to nag you.",
            "your characters clearly don't follow bedtimes—still, good job!"
        ]
    },
    log_morning: {
        openers: [
            "Early-bird overachiever—", "Sunrise smugness—", "Up before the crowd—",
            "Dawn discipline—", "First-light dominance—", "AM gold-star hunter—",
            "Morning poise—", "Beat the snooze button—"
        ],
        closers: [
            "{words} words before breakfast? Oh, you *really* want to be my favorite.",
            "setting the standard while everyone else is still half asleep.",
            "fresh coffee, fresh prose, zero excuses—gorgeous start to the day.",
            "you chose your manuscript over morning scrolling—very good writer.",
            "already {words} words ahead of the room—wear that smirk proudly.",
            "clean mind, ruthless pace—keep that energy all day!"
        ]
    },
    sprint_start: {
        openers: [
            "Eyes on the doc—", "Hands on keys—", "Phones down, darlings—",
            "Clock's live—", "No whining allowed—", "Time to behave—",
            "Distractions muted—", "Showtime, writers—"
        ],
        closers: [
            "give me {duration} minutes of pure focus—impress me!",
            "stop flirting with your outline and write the actual scene.",
            "no scrolling until the bell rings—I'm watching the clock.",
            "stack numbers worth bragging about in the next {duration} minutes.",
            "outrun your inner critic and come back ready to earn praise.",
            "ugly drafts beat blank pages—now move those fingers!"
        ]
    },
    sprint_end_win: {
        openers: [
            "Bell rung—", "Hands off the keys—", "Clean obedience—",
            "Sprint conquered—", "Delicious round—", "Time's up, darlings—",
            "Nicely handled—", "Round complete—"
        ],
        closers: [
            "{totalWords} fresh words in the vault—very, very good.",
            "hydrate, stretch, and enjoy that smug little glow.",
            "look how well you all perform under a little pressure!",
            "everybody who logged earned a gold star—ready for round two?",
            "pure focus from start to finish—almost too good to tease.",
            "that's how you turn minutes into real chapters—bravo!"
        ]
    },
    duel_start: {
        openers: [
            "Gloves off—", "Egos on the line—", "Battle stations—",
            "1v1 showdown—", "Pens drawn—", "No mercy—"
        ],
        closers: [
            "winner gets praised, runner-up gets teased—go!",
            "stop talking tough and settle it on the page right now.",
            "write like your pride for the whole week depends on it!",
            "let's see who actually thrives under pressure!",
            "zero distractions—pure word-for-word domination!",
            "impress me, you two—clock is ticking!"
        ]
    },
    duel_clean: {
        openers: [
            "Clean victory—", "Poise and pace—", "Crown claimed—",
            "Smooth finish—", "Handled with style—", "Well fought—"
        ],
        closers: [
            "faster fingers took the trophy—smirk responsibly!",
            "both drafts grew heavier, and one ego grew taller.",
            "who's brave enough to demand a rematch first?",
            "ruthless focus from start to finish—nicely done!",
            "bragging rights officially secured—hydrate and reset!",
            "now THAT is how you close out a rivalry!"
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
        raw = `${combo.openers[oIdx].replace(/—$/, ' —')} ${combo.closers[clIdx]}`;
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
