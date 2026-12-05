# Proposal for rolling training splits

A rolling split answers “Which plan do I train next?” Today follows a numbered list of workout plans and optional rest days. The list repeats after its last item. A workout stays next even if a week passes before you train.

## Create a split from existing plans

In **Menu → Plans**, choose **Create split**, give it a name, and select existing Markdown workout plans in the order you want to train them. For an Upper/Lower split, select `Upper.md` first and `Lower.md` second. Use a separate Markdown note for the split itself. Its list would link to the plans, for example:

```markdown
# Upper/Lower

1. [[Upper]]
2. [[Lower]]
```

The exercise instructions, sections, and supersets live in the linked notes. Editing `Upper.md` updates what you see the next time you start Upper. The same list can represent Push → Pull → Legs or a four-session rotation such as Upper → Lower A → Upper → Lower B. Each appearance of Upper in that list has its own turn. See the [existing workout plan format](WORKOUT-PLANS.md).

### Push/Pull/Legs with one rest day after Legs

```markdown
# Push/Pull/Legs

1. [[Push]]
2. [[Pull]]
3. [[Legs]]
4. Rest
```

Each numbered `Rest` item gives you one local calendar day of rest. For two days, put `Rest` on two consecutive numbered lines. If you finish Legs on Friday, Today shows **Rest day** on Saturday and offers **Push** on Sunday. If you skip Legs on Friday instead, Friday becomes the rest day and Push comes up Saturday. You can also choose **Skip Rest** to reach Push immediately.

### Optional rest-day notes

`4. Rest - optional easy cardio` and `4. Rest: optional easy cardio` both give you one rest day. Today shows **Rest day** with “optional easy cardio” underneath. You can log cardio if you do it. The rest day passes on schedule either way.

For each numbered item, trim the surrounding whitespace. A wiki link such as `[[Rest]]` selects a workout plan of that name. For plain text, recognize `Rest` regardless of capitalization, either alone or followed by a hyphen or colon and a nonempty note. Spaces on either side of the separator are optional, so `Rest-optional easy cardio` and `Rest:optional easy cardio` also work. Trim the note and preserve its wording, punctuation, and capitalization. Flag other plain text such as `Restorative yoga` at its line so the author can choose `[[Restorative yoga]]` for a plan or `Rest - restorative yoga` for a rest-day note.

## A week in Today

On Monday, Today shows **Up next · Upper**. Tap **Start** and log sets through the usual plan form. Choose **Done** on the final section when you consider Upper finished, even if you shortened the workout. For the rest of Monday, the split card reads **Upper complete** with **Next session: Lower** underneath. The card stays in that completed state if you reopen Today. Completing Lower at the end of the cycle works the same way.

On Wednesday, you miss the gym. On Friday, Today still shows **Up next · Lower**. Start Lower and finish it to bring Upper around again. Opening the app, logging an unrelated workout, or letting more days pass leaves Lower next. There is no catch-up queue.

## Rest between sessions

After you complete a workout, Today displays its completion for the rest of the day. The next item starts the following day. Adding `3. Rest` after Lower in the Upper/Lower example gives the week above this ending:

| Day | What the split card shows |
| --- | --- |
| Friday, after logging Lower | **Lower complete** · Next session: Upper |
| Saturday | **Rest day** · Upper is next on Sunday |
| Sunday, or the next time you open Today | **Up next · Upper** with **Start** |

Rest days pass automatically at local midnight, including when the app is closed. Once the rotation reaches a workout, it waits there until you finish or skip it. Regular **Log set** stays available on rest days.

| Action | Effect on the rotation |
| --- | --- |
| **Done** on the final section | Complete this turn and advance one place. Earlier **Done** actions move through the sections of the current plan. |
| **Stop plan** | End the current attempt and keep this turn next. Sets already logged stay in the session. |
| **Skip** on Today | Move forward exactly one numbered item immediately, including when the current or next item is Rest. Skipping creates no workout or completion. |
| **Reset split** in the split menu | Return to the first numbered item, even during a rest day. For Upper/Lower, that means Upper. Prior workouts and their sets stay in history. |

## How it fits the journal

Today would continue to show plans scheduled for a particular date. Starting a plan from the split suggestion would identify that attempt as part of the rotation. Following a dated plan independently, even one that uses the same exercises, would leave the split in place.

The vault would store the active split, its next list position, the last completion date, and the date to offer **Start** again so Obsidian and the standalone app could agree after sync. Today's existing plan progress is device-local, and finishing the final section currently uses the same stop action as leaving early. The proposed workflow would distinguish those outcomes and apply each completion or skip only once. The split needs no changes to recorded set measurements or workout history.
