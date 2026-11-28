---
name: designing-game-features
description: 'Designs and implements accessible gameplay changes in Corro, from player intent to server rules, focus, speech, and tests. Use before adding or changing a game feature, rule, card effect, turn flow, board or hand interaction, shortcut, dialog, menu, mobile gesture, or announcement. Covers keyboard and touch, package and engine boundaries, private state, Axe, and mandatory real NVDA tests with Guidepup.'
---

# Designing game features

Start with the player making a decision, not with a handler, gesture, or ARIA attribute. Read [AGENTS.md](../../../AGENTS.md) for the rules, [game families](../../../docs/game-families.md) for the relevant interaction model, and [accessibility](../../../docs/accessibility.md) for the patterns already proven in play. Trace the closest existing action from its control through the server and back to the affected players; [the end-to-end flows](../../../docs/flows.md) show where to look. If a change affects package authors, read the matching section of [the package format](../../../CORRO_FORMAT.md) before choosing the implementation.

## 1. Describe the player decision

Write a short before-and-after scenario: who can act, what triggers the action, what makes it available, what happens on success, and what happens on refusal or cancellation. Include the other player's view when it differs. For a stateful rule, check whether timeout, a bot, a departing player, or reconnection can reach the same decision. Use a game rule from the existing family when it already fits; do not make a new family or change the shared engine just to give a package new words or art.

## 2. Design discovery, execution, and return together

- Walk the shortest path from the place where a player needs the action. Name the entry point, the primary action, and how to find secondary actions with desktop keyboard and screen reader, touch and mobile screen reader, and a pointer. Name the next focus target after activation, refusal, Escape, or dismissal. If the opener can disappear, identify the surviving control or item that is the logical return point.
- Reuse the board cursor, roving hand, action toolbar, and popup or dialog patterns that match the existing family. Distinguish exploration from activation and confirmation: moving through choices must not commit an action. Test new shortcuts from the actual focused control, including editable fields and open dialogs where applicable.
- A rotor action, long press, hover, or shake can make a path faster, not replace a discoverable control. In the property board, the separate **More game actions** button remains usable without the rotor or a motion grant; `aria-actions` is an enhancement. Use the existing touch-capability decision and a real touch browser context for testing, not a narrow desktop window.

## 3. Decide who knows and who speaks

- Draw the boundary between the authoritative command, each player's projected state, and local UI. Write down who can see and hear each fact, especially when hands, choices, answers, or roles are private. Test the actor and a rival; include other roles or a resumed session when they can observe a different result.
- Sketch the spoken sequence for the actor and the observer before implementing. Identify which facts come from the server and which belong to local navigation or feedback. Trace the order through events, animation, focus, and DOM reconciliation without adding a second voice. Keep the two locale variants in mind from the start.
- Use the lessons we already paid for: after a property token lands, moving the exploration cursor silently preserves the roll narration; moving real focus there interrupts it on VoiceOver. For card actions, keep focus on the real card and reuse the existing hand-update pacing after the announcement, rather than adding a hidden focus target or delaying the authoritative state. See [how announcements reach the ear](../../../docs/accessibility.md#how-a-line-reaches-the-ear).

## 4. Specify the evidence before building

- **Rules and projection:** cover the decision and refusal in the smallest useful test, with deterministic inputs. Use an end-to-end match when the result depends on delivery between players, action order, or restoration.
- **Browser and Axe:** drive the real controls through the states identified above, including the refusal, focus return, and touch alternative where applicable. Audit the transient state before dismissing it. Use [verifying-changes](../verifying-changes/SKILL.md) for the test order and visual checks, and [reviewing-prs](../reviewing-prs/SKILL.md) to investigate regressions rather than guessing from the last failed assertion.
- **Real screen-reader coverage:** [Guidepup](https://github.com/guidepup/guidepup) driving real NVDA is Corro's most realistic automated screen-reader test: the player input goes through NVDA and the assertions use what it actually speaks. For the mandatory gate in [AGENTS.md](../../../AGENTS.md#non-negotiable-rules), add or extend an NVDA test for the feature and get the relevant tests passing on the proposed change. Use the real widget in the gallery when that proves the behavior, or play the match when the command, state change, or announcement order is what must be heard. Assert the facts and their order when it matters, not NVDA's exact wording. Follow the [NVDA procedure](../../../screen-reader/README.md). NVDA does not stand in for VoiceOver or TalkBack; verify mobile-specific behavior on the relevant reader when possible and report what was not verified.

Before handing off, report the routes exercised, the speech result, and any unverified environment. A test written but not run is not evidence that the feature is ready.
