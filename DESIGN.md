# New World Order — Game Design (v0.1)

This document turns the original brief (`AI prompt.docx`) into concrete rules. Where the
brief left a question open, a default was chosen. Those choices are marked **[decision]** and
can be changed. All the tuning numbers live in `shared/rules.js` and `server/game/engine.js`.

## The board
- A hex grid shaped like a flattened globe. It wraps east–west, and there is polar ice at the
  top and bottom. The grid is 60×34 hexes for 2 players and up to 78×44 for 5.
- It is generated fresh for every game from fractal noise, giving continents, islands,
  mountains, forests, deserts and tundra.
- The host picks three settings: number of players (2–5), the amount of land (mostly ocean /
  normal / lots), and how many computer countries there are (few & larger / normal / many &
  smaller). There is also random variation on top of those settings.

## Fairness of the generated map
Each map has to pass these checks. If it fails, it is thrown away and a new one is generated:
- Player capitals are spread as far apart as possible, and on landmasses big enough to hold them.
- **Every player starts with exactly the same number of hexes**, all on land the player can reach.
- Every player has at least 3 coastal hexes, so nobody is landlocked.
- No player is much closer to a rival than the others are (ratio of at least 0.5).
- Natural resources are topped up until every player has the **same total resource value**,
  including at least 3 oil, 2 metals and 2 grain.
- Computer-country governments are chosen (best of 500 tries) so that each player has a
  **similar balance of friendly vs hostile computer countries** within 5 hexes.
- Everyone starts with the same GDP ($1T), treasury, technology (3.0), happiness and army.
- The fairness numbers are shown in-game, under *Last year* on turn 1.

## Turns **[decision: simultaneous]**
One turn is one year, starting in 2026. Each turn works like this:
1. All players plan secretly and at the same time, like *Diplomacy*. This keeps a 5-player
   online game moving, because nobody waits for 4 other people in a row.
2. The turn resolves when every human player has submitted, or when the turn timer runs out.
   A player who misses the timer keeps last year's budget and gives no other orders.
3. The computer countries write their orders with the same rules and resolve at the same time.

The default game is 25 years with 5-minute turns, so roughly 2 hours.

The order of resolution is: budgets → new units → diplomacy (aid, annexation) → espionage →
movement & battles (in random order) → culture, influence & revolutions → growth of GDP,
happiness and technology → victory check.

## Winning **[decision]**
1. **Domination:** control a set share of all land. By default this is 40% with 2 players,
   36% with 3, 33% with 4 and 30% with 5.
2. **Last nation standing.**
3. **Time limit:** when the last year ends, the highest **power score** wins.
   Power score = 60 × (your share of world GDP) + 40 × (your share of world land).

## The facets of a country
| Facet | How it works |
|---|---|
| **Economy** | GDP. Taxes (10–50%) are your income. Spending on economy & infrastructure raises growth, with diminishing returns. You can borrow up to 50% of GDP at 6% interest. Debt over 30% of GDP hurts growth and happiness. |
| **Happiness** | Raised by welfare spending and grain. Lowered by high taxes, debt, battle losses and lost territory. Below 35, the economy slows. Below 20, riots can break out: armies desert and GDP falls. |
| **Military** | Armies (on land) and fleets (at sea) are pieces on the map. Building them costs money, and they cost upkeep every year. |
| **Technology** | Rises with tech spending, and everyone gets a little each year as the years pass. Countries that fall behind catch up slowly. **Every 2 tech levels you are ahead of an enemy gives +1 on every battle die.** Technology also adds a little GDP growth. |
| **Natural resources** | Oil, metals and grain hexes bring in revenue. Spending on extraction raises that revenue. **Oil** fuels your military: 10 units, plus 5 per oil field. If you have more units than that, you get −1 on all dice and pay +50% upkeep. **Metals** make new units up to 30% cheaper. **Grain** adds happiness. |
| **Diplomacy** | Aid to computer countries earns influence. **Annex** an allied computer country peacefully once your influence reaches its threshold (60 + 6 per hex). Military aid makes them build armies. A **call to arms** makes your allies attack a target. Aid to another player is a cash transfer. |
| **Espionage** | Secret operations against any country, including other players: gather intelligence (reveals their secret stats and units for 3 years), sabotage the economy, incite unrest, steal technology, or fund a revolution (computer countries only). Your chance of success depends on how much you spend compared with their counter-intelligence. If your agents are caught, the target learns who sent them. |
| **Cultural influence** | Culture spending builds *culture power*, which spreads every year to computer countries within 6 hexes. Allied countries gain influence (toward annexation). Enemy countries gain revolutionary pressure toward your government. |

## Governments **[decision]**
Players choose Democracy, Communism or Monarchy. Computer countries can also be **Military
Dictatorships**, which are hostile to everyone.

| | Democracy | Communism | Monarchy | Dictatorship (computer only) |
|---|---|---|---|---|
| Growth | best | weakest | middle | weak |
| Happiness | high, changes fast | low | stable | low |
| Technology | ×1.2 | ×1.0 | ×0.9 | ×0.8 |
| Culture | ×1.4 | ×0.9 | ×1.1 | ×0.6 |
| Espionage | ×0.85 | ×1.35 | ×1.0 | ×1.2 |
| Diplomacy | ×1.1 | ×0.9 | ×1.4 | ×0.6 |
| Unit cost | ×1.0 | ×0.8 | ×0.95 | ×0.8 |
| Resources | ×1.0 | ×1.1 | ×1.3 | ×1.1 |
| War weariness | ×2.0 | ×0.8 | ×1.0 | ×0.5 |

**Alliances (from the brief):** a computer country with the same government as a player is
that player's **ally**. Allies:
- trade with the player (+1% of their GDP as income),
- share half of their natural resources,
- give the player full sight of their territory,
- can be annexed peacefully,
- will answer the player's calls to arms.

A player cannot attack an ally. Computer countries with a different government are
**enemies**. A player can conquer them, or push them into a **revolution**. When a
country's revolutionary pressure (made worse by unhappiness) passes its threshold, the
rebels roll two dice and need 7 or more. If they succeed, the country switches to your
government and becomes your ally. Several players can share a government, and then they
compete for the same allies. Players are always **rivals** of each other and can attack each
other at any time.

## Combat (dice)
Battles work like Risk:
- Each round, the attacker rolls up to 3 dice and the defender up to 2. Dice are compared
  highest against highest, and ties go to the defender. Rounds continue until one side is
  wiped out.
- Modifiers: the defender gets +1 in mountains and +1 in a capital. A side gets +1 for every
  2 tech levels it is ahead. The attacker gets −1 when landing from the sea. A side with a
  fuel shortage gets −1.
- An undefended capital is still guarded by 2 militia.
- **Capturing a computer country's capital conquers all of it.** If a player loses their
  capital, they lose 20% of GDP and their capital moves to another hex.
- Armies move 1 hex per turn. Fleets move up to 3 sea hexes. Armies can cross up to 5 sea
  hexes if there is 1 fleet per 2 armies next to the hex they leave from.
- The dice pane replays every battle you could see.

## Fog of war
- You see units within 2 hexes of your territory and of your units.
- You see everything in allied countries and in countries you are spying on.
- The political map (who owns which hex) is public.
- Other countries' GDP and technology are shown as rough estimates unless you have intelligence on them.

## Saved data
Every game saves:
- the starting state (turn 0),
- the full state after every turn,
- what happened each turn,
- every country's orders for every turn, both human and computer.

This allows auditing and could support a replay viewer later.

## Ideas for later
- Chat and negotiation, treaties, and alliances between players.
- Events: disasters, elections, oil shocks.
- Unit types such as air forces and missiles, plus nuclear deterrence.
- More government types (theocracy, federation), and changing your own government.
- Trade routes, sanctions, and the United Nations.
- A real 3D globe view.
- Stripe entry fees, ranked matchmaking, and an Elo rating.
