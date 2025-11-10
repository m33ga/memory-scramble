## MIT 6.102 (Spring 2025) Problem Set 4: Memory Scramble
The code provided for
[https://web.mit.edu/6.102/www/sp25/psets/ps4](https://web.mit.edu/6.102/www/sp25/psets/ps4).

Exploring programming with concurrent use of a shared mutable data type.

---

## Board

The `Board` class manages the game where multiple players can flip cards simultaneously to find matching pairs. 
It stores a grid of cards with their current state (face-down, face-up, or removed), tracks which player controls which cards, which player flipped the card. 
Each player can be in one of three phases: not controlling any cards, controlling their first card, or having matched a pair. 
The board uses helper types like `CardState` (representing whether a card is down/up/gone) and `PlayerState` (tracking a player's current phase).

## Gameplay

Player from top right corner controls card A, the other 2 players are waiting for control.

![](images/img1.PNG)

Player from top right corner opens a non-matching card and loses control. Another player takes control, while the other one is still waiting.

![](images/img2.PNG)

Cards still stay face up until player who opened them makes another move.

## Tests
Unit tests cover all game rules.

![](images/tests.PNG)

## Simulation

During simulation with 4 players, 100 tries each and a max delay of 2ms in between requests, only the supposed exceptions are raised. No unexpected stuff.

![](images/simulation.PNG)

## Concurrency Problems

#### Multiple players trying to take control of the same card simultaneously

This is solved by cooperative concurrency which only gives control when awaiting, operations can not be interrupted unexpectedly.

#### Circular deadlocks

This is solved by game rules not allowing waiting for a second card.

#### Atomicity of changes

> Note that you decide which changes are atomic.

Responding to watchers regarding board changes can introduce confusion in watchers if not done properly.
When 2 cards are flipped/removed, watchers might not receive the second response (or might receive the second but not the first one).
This is why I decided to group this kind of changes in batches and return them on the next move (except when there is someone awaiting control or the next move of the player will await control).
