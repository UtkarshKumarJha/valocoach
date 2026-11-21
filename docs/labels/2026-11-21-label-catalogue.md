# Kill / death label catalogue (brainstorm, 2026-11-21)

Three agents brainstormed this list in parallel, and I merged and de-duplicated it:
- **Web research:** coaching glossaries and guides.
- **Player intent and psychology.**
- **Tactics, checked against our data:** whether the match data can detect each label.

The 22 labels the labeler already has are not repeated here. Where a label sharpens an existing one, the row says so.

**Detect column:**
- **A** = automatic from the Henrik v4 data we already store.
- **P** = proxy only (rough or partial signal).
- **H** = only a human (or a VOD) can judge.

## 0. Status after the first build (2026-11-21)
**Built:**
- The labeler now asks two optional questions on every round: **decision** (good / fine / bad idea) and **motive** (team / objective / self / instinct / emotion / forced).
- It also saves the moment's context automatically: outcome (won / lost / a teammate's fight), alive numbers before the kill, and pre/post plant.

**18 new detectors, in the labeler only:**
- THREW_ADVANTAGE (up by 2+)
- FED_OFF_TEAMMATE
- CHASED_AFTER_KILL
- STAYED_AFTER_KILL
- BUNCHED_DEATH
- SWING_INTO_TWO
- SWING_INTO_OP
- WRONG_RANGE
- DIED_TO_ECO
- NO_ARMOR_WITH_CREDITS
- FAILED_SAVE
- SAT_ON_SPIKE
- DIED_ON_DEFUSE
- RETAKE_TRICKLE
- ECO_HERO
- DEFUSE_DENIED_KILL
- RETAKE_TOGETHER_KILL
- EXIT_FRAG

They join the player report only after labels show they are accurate.

**Corrections from checking the real pool data** (787 matches, 123k kills). Several "A" labels below are **not** possible:
- **Per-round utility casts are always empty in Henrik v4.** So these can't be built: DIED_NO_UTIL_CAST, UTIL_DUMP_NO_IMPACT, DIED_WITH_UTIL_LEFT.
- **Round damage is always 0, and there are no per-opponent shot counts.** So these can't be built: ONE_TAP, BODY_SHOT_LOSS, LEG_HEAVY_ROUND, CLOSE_DUEL_LOST, EMPTY_DEATH, CLEANUP_KILL, UTIL_ASSISTED_KILL, SET_UP_TEAMMATE.
- **The victim's view angle is never recorded** (0 of 5,881 kills). So these can't be built: FLANK_KILL, GIFT_KILL, WHIFFED, FAIR_DUEL_LOST, DOUBLED_ANGLE.
  - The same gap means the existing "Killed from behind" and "Facing the killer" detectors have never fired (0 of 269k pool rounds).

## 1. The big idea: separate choices instead of one long flat list

The owner's examples ("bad peek but he got the kill because he knew he was good", "exit-fragging for stats") are not new *situations*. They are **why** the player did something, and **whether it was a good idea, whatever the result**. A flat list grows without end; four separate choices don't.

| Choice | Values | Who fills it |
|---|---|---|
| **Decision** | good / neutral / bad (judged on what he could know, *not* on the result) | human |
| **Outcome** | won / lost the fight, plus impact: round-swinging / useful / irrelevant | auto |
| **Motive** | team (trade, space, info) / objective (plant, defuse, time) / self (stats, KD, survival) / instinct (read, hunch, reaction) / emotion (ego, revenge, panic, tilt, gave up) / forced (clock or numbers) | human |
| **Round context** | numbers (+ / even / −), phase (opening, mid, post-plant, retake, clutch, decided), economy matchup, resources unused (util, ult) | auto, human confirms |

With these, many named labels become combinations:
- bad decision + won = **got away with it**
- good decision + lost = **right play, lost duel**
- self + decided round = **exit frag**
- emotion + bad = **ego peek**

The report can then say "fights you won that you shouldn't have taken" next to "good plays that didn't work out".

## 2. Decision vs outcome

| Label | Kind | Meaning | Detect |
|---|---|---|---|
| GOT_AWAY_WITH_IT | flaw | A fight the situation said to avoid (dry, two enemies watching, no trader) that he won anyway | P (dry-peek rule + won) |
| AIM_CARRIED_PEEK | intent | A disadvantaged peek (enemy pre-aimed, no info) won on raw aim | H |
| GIFT_KILL | context | The kill came from the enemy's mistake: looking away, busy with someone else | P (victim's view >60° off the killer) |
| RIGHT_PLAY_LOST | good | A sound setup (trader near, util used, off-angle) and the duel was lost anyway. Don't punish it | P |
| FAIR_DUEL_LOST | context | Even 1v1, both facing each other, similar guns, lost on aim. An aim note, not a positioning note | P |
| CLOSE_DUEL_LOST | context | Died after doing 100+ damage to the killer | A (round totals) |
| WHIFFED | flaw | Had the first look (killer not facing him) and still lost | P |
| VALUE_DEATH | good | The death bought something: it was traded within 3 s or the team took the site | A |
| EMPTY_DEATH | flaw | Died for nothing: no damage, no trade, no space | A |
| LEFT_ALONE | context | Team rotated away or stacked elsewhere; not his choice | P |

## 3. Selfish / stat play

| Label | Kind | Meaning | Detect |
|---|---|---|---|
| EXIT_FRAG | context | A kill after the round was decided, on a saving or fleeing enemy | A (decided-round rule) |
| CLEANUP_KILL | context | A kill on an enemy a teammate had already damaged. Weighs less | A (round totals) |
| KILL_CHASE_LOST_ROUND | flaw | Hunted kills in an unwinnable round instead of saving | P |
| FAILED_SAVE | flaw | Died holding a 3.9k+ loadout after the round was already lost | A |
| CORRECT_SAVE | good | Lived through a lost round with a rifle or Op | A |
| BAITED_TEAMMATE | intent | Let a teammate swing first, then took the cleanup | P / H |
| BAITED_BY_TEAMMATE | context | A teammate was in range and aimed at the angle but didn't swing with him | P / H |
| REFUSED_TRADE_KD | intent | Sharpens "didn't trade": held back to protect his own KD | H (the mechanics are already detected) |
| KILLS_OVER_OBJECTIVE | flaw | Under 20 s, no plant, off site hunting; or ignored an open defuse | P |
| STAT_LURK | intent | A lurk kill after the team was already dead or done; no pressure created | P |
| LAST_ALIVE_HIDE | intent | Last alive, played to survive instead of retaking. Sub-tag: correct save, or KD protect | P |
| ECO_FARM | context | A kill on a no-armor / pistol enemy while on a full buy. Weighs less | A |
| PLAY_FOR_PICKS | intent | Spread out on purpose to take isolated 1v1s instead of hitting together | H |

## 4. Ego, tilt, emotion

| Label | Kind | Meaning | Detect |
|---|---|---|---|
| EGO_PEEK | flaw | Dry-peeked a known strong angle (Op, stack) to prove a point | P (same angle as an earlier death) / H |
| REVENGE_REPEEK | flaw | Re-peeked the same enemy or spot that just killed or hurt him | P |
| INSTANT_REPEEK | flaw | Came straight back out of the same spot after trading shots | H |
| LOW_HP_REPEEK | flaw | Fought again while hurt instead of falling back | H (no HP data) |
| OVERHEAT | flaw | Got a kill, pushed forward and died within ~6 s. Covers "high after a multikill" and "defender pushed after the opening pick" | A |
| STAYED_AFTER_KILL | flaw | Got a kill, then died within 5 s at nearly the same spot | A |
| PANIC_SWING | flaw | Swung out under util or push pressure with no plan | H |
| FROZE | flaw | Neither held nor left a contested spot | H |
| GAVE_UP | flaw | Stopped playing properly once the round looked lost | H |
| TILT_CHAIN | context | First death of the round 3+ rounds in a row | A |
| FRUSTRATION_SOLO | flaw | Left the group alone during a team loss streak | P |
| AUTOPILOT | flaw | The same spot (±3 m) at the same clock across 4+ rounds, and the enemy pre-aimed it. Wider than "repeat death spot", which needs 3 deaths in one match | A |
| BURNED_OFF_ANGLE | flaw | Died on an off-angle the enemy had already seen in an earlier round | P |
| HERO_PEEK | flaw | Defender died early, outside the site, taking an aggressive duel and giving away numbers | P (needs site regions) |

## 5. Hero, instinct, clutch

| Label | Kind | Meaning | Detect |
|---|---|---|---|
| READ_PAID_OFF | good | Pre-rotated or pre-aimed on a read, and it was right | H |
| READ_WRONG | context | Committed to a read that was wrong. Judge the logic, not the result | H |
| FLANK_KILL | good | Kill from >120° behind the victim's view | A |
| HUNCH_FLANK | intent | A flank on instinct with no info that landed behind enemy lines | H (built on FLANK_KILL) |
| NO_INFO_PUSH_WON | intent | Early aggression with no util or info that worked. Pair it with "got away with it" or "read paid off" | P |
| NO_INFO_PUSH_LOST | flaw | The same push, punished | P |
| TIMING_OUTPLAY | good | Swung while the enemy was busy: facing a teammate, using util, defusing | P (victim's view direction) |
| OFF_ANGLE_KILL | good | A kill from an unusual spot the victim wasn't checking | P |
| PREFIRE_KILL | good | Shots were already on the spot as the angle opened | H |
| SHOULDER_BAIT_KILL | good | Baited an Op shot with a shoulder peek, then swung on the reload | H |
| REACTION_KILL | context | The enemy swung on him; he was holding and reacted faster | H |
| CLUTCH_RESULT | context | Last alive vs X, won or lost | A |
| CLUTCH_ONE_AT_A_TIME | good | In a 1vX, each kill was against one enemy only | A (view cones) |
| CLUTCH_PEEKED_TWO | flaw | In a 1vX, died with two or more enemies looking at him | A |
| CLUTCH_PLAYED_TIME | good | Used the spike or round clock to make enemies come to him | P |
| CLUTCH_RUSHED | flaw | Forced a duel in a 1vX with time still in his favour | P |
| MULTI_KILL | good | 3k / 4k / ace | A |
| NINJA_DEFUSE | good | Defused with every living attacker more than 20 m away | A |
| FAKE_DEFUSE_KILL | good | Tapped the spike to draw an attacker out, then killed them | H (we only get completed defuses) |

## 6. Peeks and duels

| Label | Kind | Meaning | Detect |
|---|---|---|---|
| SWING_INTO_TWO | flaw | Died while 2+ enemies within ~25 m were looking at him (peeked a crossfire or two angles) | A (view cones) |
| CROSSFIRE_KILL | good | Got the kill while a teammate covered the victim from a >45° different angle | A |
| DOUBLE_SWING | good | He and a teammate both got kills in the same fight within 1.5 s | A |
| FED_OFF_TEAMMATE | flaw | Died to the same enemy who killed a teammate <3 s earlier, near the same spot, one by one | A |
| BUNCHED_DEATH | flaw | Two teammates died within 2 s and 3 m of each other (one spray or one molly) | A |
| DOUBLED_ANGLE | flaw | At his death the nearest teammate watched the same direction, and the killer came from the open side | A |
| SWING_INTO_OP | flaw | Dry-swung a long sightline held by an Operator | A (killer weapon + distance) |
| WRONG_RANGE | flaw | Fought at a range his gun loses: shotgun >12 m, SMG >25 m, Op <6 m | A |
| SHOTGUN_CORNER_DEATH | flaw | Cleared a tight corner into a shotgun with no util or trade | A |
| HUGGED_CORNER | flaw | Held right on the cover edge, so the swinging enemy crossed the screen too fast to hit | P |
| COMMON_ANGLE_PREAIMED | flaw | Held the default spot and got one-tapped on arrival | H |
| LONG_RANGE_DUEL | context | Duel at more than 35 m | A |

## 7. Weapon and aim

| Label | Kind | Meaning | Detect |
|---|---|---|---|
| LOST_WITH_BETTER_GUN | flaw | His loadout was worth 1500+ more than the killer's | A |
| ECO_HERO | good | A kill on a cheap buy against a rifle or Op | A |
| OP_LOST_FIRST_FIGHT | flaw | Lost the Op in his first fight of the round | A |
| OP_PICK | good | Operator kill | A |
| ONE_TAP | good | One headshot, no other hits on that victim | A (round totals) |
| BODY_SHOT_LOSS | flaw | Lost the duel with 0 headshots and 2+ body shots on the killer | A (round totals) |
| LEG_HEAVY_ROUND | flaw | More than 30% of his hits that round landed on legs | A |
| SHERIFF_PLAY | good | Sheriff, Guardian or Marshal kill with headshots | A |
| ABILITY_KILL | good | Kill with an ability or ult | A |
| DIED_TO_UTILITY | flaw | Stood in a molly or nade, or failed to leave it | A |
| KNIFED | flaw | Killed by a melee hit | A |
| PICKED_UP_GUN_KILL | context | Kill with a gun he didn't buy | P |
| WALLBANG | context | Kill or death through a wall | H |

## 8. Utility

| Label | Kind | Meaning | Detect |
|---|---|---|---|
| DIED_NO_UTIL_CAST | flaw | Died at any point in the round having cast nothing. The existing tag only covers the first 22 s | A (casts can't happen after death) |
| DIED_WITH_UTIL_LEFT | flaw | Died with charges still in hand | P (kit + credits spent) |
| DIED_WITH_ULT | flaw | Died with his ult likely ready | P (rebuilt from kills, plants and defuses; orbs unknown) |
| UTIL_ASSISTED_KILL | good | His kill had an assist from a teammate who did 0 damage (a flash, stun or suppress) | A |
| SET_UP_TEAMMATE | good | He was the 0-damage assist on a teammate's kill | A |
| FLASH_PEEK_WIN | good | An entry kill by a flash agent who cast flashes that round | P (no timing) |
| POSSIBLY_BLINDED | context | Died near an enemy flash agent who had cast flashes | P (weak) |
| UTIL_DUMP_NO_IMPACT | flaw | 3+ casts in a round with no damage and no assists | A |
| UTIL_DUMPED_EARLY | flaw | All util gone early, then died late with nothing | H (no cast timing) |
| PEEKED_LATE_OFF_UTIL | flaw | Peeked after his util had already worn off | H |
| EARLY_CONTROLLER_DEATH | flaw | Controller died before smoking the execute | P |
| RECON_INFO_KILL | good | A kill in a round where a teammate's recon was cast | P |
| ONE_WAY_DEATH | flaw | Killed through a one-way smoke | H |
| TEAMFLASHED | context | Died blinded by his own team's flash | H |

## 9. Economy

| Label | Kind | Meaning | Detect |
|---|---|---|---|
| DIED_TO_ECO | flaw | On a full buy, killed by an enemy whose loadout was under 2000 (handed over a rifle) | A |
| FORCE_BUY_KILL | good | A kill on a team force-buy against a full buy | A |
| BROKE_THE_SAVE | flaw | Bought big while most of the team saved | A |
| DIDNT_BUY_WITH_TEAM | flaw | Ecoed while the team full-bought, with 3900+ in the bank | A |
| NO_ARMOR_WITH_CREDITS | flaw | Died on a gun round with no or light armor and 1000+ unspent | A |
| FOUGHT_ON_SAVE | flaw | Took a fight with no upside on a save round | P |
| BONUS_ROUND_GREED | flaw | Died dry on the bonus round after winning the pistol round | P |
| GUN_FED_TO_ENEMY | flaw | An enemy later killed with the gun he dropped | P |
| GUN_PICKUP_DEATH | flaw | Died going for a dropped gun in contested space | H |
| ROUND_TYPE | context | Pistol / bonus / eco / force / full buy, as a context tag | A |

## 10. Spike and post-plant

| Label | Kind | Meaning | Detect |
|---|---|---|---|
| DIED_RIGHT_AFTER_PLANT | context | Died within 10 s of his own plant | A |
| UNSAFE_PLANT_DEATH | flaw | Planted in the open with no cover and died on or right after the plant | P (needs plant zones) |
| SAT_ON_SPIKE | flaw | Attacker died within ~5 m of the planted spike while nobody covered from range | A |
| POST_PLANT_CROSSFIRE_KILL | good | A post-plant kill while two attackers watched the spike from >60° apart | A |
| POST_PLANT_OVERPEEK | flaw | Went hunting after the plant instead of playing time | P |
| DEFUSE_DENIED_KILL | good | Killed a defender within 2 m of the spike (played for the defuse) | A |
| UNCLEARED_DEFUSE_DEATH | flaw | Died on the spike with attackers alive who could see it | A |
| LET_DEFUSE_HAPPEN | flaw | Attacker alive and more than 20 m away when the defuse finished | A |
| STICK_COVER_KILL | good | Killed someone challenging a teammate's defuse | P |
| UTIL_DENIED_DEFUSE | good | An ability killed or forced off the defuser | A |
| HOPELESS_RETAKE_DEATH | flaw | Died retaking after a defuse was already impossible (should have saved) | A |
| RETAKE_TRICKLE | flaw | Defenders retook one at a time, 3 s+ apart, and he was one of them | A |
| GROUPED_RETAKE_KILL | good | A retake kill with 2+ teammates within 15 m | A |
| LATE_NO_PLANT_DEATH | context | Attacker died after ~85 s with the spike not planted | A |
| SLOW_ROUND_WASTE | flaw | A mid-round fight or hesitation that left too little time to plant | P |
| SPIKE_CARRIER_ENTRY | flaw | The spike carrier took first contact | H (no carrier field) |
| FELL_FOR_FAKE | flaw | A post-plant attacker left cover on the defuse sound and died | H |

## 11. Numbers and round state

| Label | Kind | Meaning | Detect |
|---|---|---|---|
| THREW_ADVANTAGE | flaw | Died untraded while his team was up in numbers | A |
| FORCED_WHILE_DOWN | context | A fight forced while down in numbers. Low blame | A |
| FIRST_DEATH_UNTRADED | flaw | His team's first death, and nobody traded it | A |
| GOT_TRADED | good | His killer was killed within 3 s | A |
| TRADE_TOO_LATE | context | He killed a teammate's killer 3 to 6 s later (outside the window) | A |
| ENTRY_UNFOLLOWED | context | He entered and nobody followed within the trade window. Not his fault | A |
| INFO_DEATH_ROUND_WON | context | First death, but the team won the round | A |
| DESPERATION_PEEK | context | A peek forced by the clock (attack under 15 s with no plant, or stopping a defuse) | A |
| LAST_ALIVE_HUNT_DEATH | flaw | Last alive post-plant attacker died 15 m+ from the spike, hunting | A |

## 12. Map control and rotations
These need callout or site regions, which we can build from the valorant-api map data.

| Label | Kind | Meaning | Detect |
|---|---|---|---|
| CAUGHT_ROTATING | flaw | Died alone in a connector during the rotation window | P |
| LATE_ROTATE_DEATH | flaw | Rotated late and ran into attackers already set on site | P |
| OVER_ROTATE | context | Left the site on a fake, and the real hit came where he left | P |
| TRANSITION_KILL | good | Caught an enemy crossing open ground or rotating | P |
| EARLY_AGGRO_DEATH / KILL | flaw / good | Attacker death, or defender kill, in the first 20 s on the attackers' half | P |
| MID_CONTROL_FIGHT | context | A fight for mid early in the round | P |
| HOLDING_TOO_DEEP | context | Defender died far behind the site after the plant | P |
| ROLE_ABANDON | flaw | Off role: sentinel pushing early, duelist at the back, controller dying before smoking | P |
| CROSSFIRE_BROKEN | flaw | Left his crossfire partner | H |
| UTIL_NO_FOLLOW | flaw | Util thrown and nobody used it | H |
| AFK_SPAWN | context | Flagged as stayed in spawn or AFK | A |

## 13. Needs a VOD: the data can't see these
Our data has positions only at kills, plants and defuses, plus per-round totals. It has no movement, HP, reload state, held item, blind or debuff state, sound, comms, crosshair, spike carrier, or defuse starts. These labels need a human watching the replay:
- **Movement:** jiggle peek, wide swing, shoulder peek, Ferrari peek, running and gunning, cutting the pie, loud approach.
- **Weapon and item state:** died reloading, peeked with an ability out, panic spray.
- **Blind and status:** died flashed, utility-enabled kill on a debuffed enemy, died after being revealed.

## 14. Recommended next step (my call)
1. **Add the Motive and Decision choices to the labeler** (two small button rows), with Outcome and Round context auto-filled. This covers the owner's examples (instinct peek that worked, exit frag, stat play, ego, tilt) without a 120-button list.
2. **Then add about 15 automatic detectors** that are exact on our data and high-value:
   - THREW_ADVANTAGE
   - FED_OFF_TEAMMATE
   - OVERHEAT
   - STAYED_AFTER_KILL
   - FAILED_SAVE
   - RETAKE_TRICKLE
   - DIED_TO_ECO
   - LOST_WITH_BETTER_GUN
   - WRONG_RANGE
   - EMPTY_DEATH
   - SWING_INTO_TWO
   - DOUBLED_ANGLE
   - SAT_ON_SPIKE
   - UTIL_ASSISTED_KILL
   - EXIT_FRAG
   - DIED_NO_UTIL_CAST
3. Leave the H labels as optional free tags. They're for the future replay-upload feature.

**Unverified assumptions:**
- "Round totals" damage rules can be polluted by an earlier fight in the same round.
- Thresholds (3 s trade, 20° view cone, 1500 loadout gap, and so on) are starting values to tune on labeled data.
- Whether an Op's secondary_fire means it was scoped isn't confirmed.
