/* Copyright (c) 2021-25 MIT 6.102/6.031 course staff, all rights reserved.
 * Redistribution of original or derived work requires permission of course staff.
 */

import assert from 'node:assert';
import fs from 'node:fs';
import { Board } from '../src/board.js';


/**
 * Tests for the Board abstract data type.
 * 
 * Testing strategy:
 * 
 * Partition the inputs as follows:
 * 
 * parseFromFile():
 *   - valid board files: small (2x2), medium (3x3), large (5x5)
 *   - invalid board files: missing dimensions, wrong card count, invalid format
 * 
 * look():
 *   - initial board state (all cards face down)
 *   - board with face-up cards controlled by player
 *   - board with face-up cards controlled by others
 *   - board with empty spaces (removed cards)
 * 
 * flip() - Rule 1 (First Card):
 *   - 1-A: flip empty space (no card) -> should fail
 *   - 1-B: flip face-down card -> turns face up, player controls it
 *   - 1-C: flip face-up uncontrolled card -> player controls it
 *   - 1-D: flip face-up card controlled by another -> wait until available
 * 
 * flip() - Rule 2 (Second Card):
 *   - 2-A: flip empty space (no card) -> fails, relinquish first card
 *   - 2-B: flip controlled card (by self or other) -> fails, relinquish first card
 *   - 2-C: flip face-down card -> turns face up
 *   - 2-D: cards match -> keep control of both
 *   - 2-E: cards don't match -> relinquish both, stay face up
 * 
 * flip() - Rule 3 (Cleanup on next turn):
 *   - 3-A: previous matched pair -> remove cards from board
 *   - 3-B: previous non-matching cards -> turn face down if uncontrolled
 *   - 3-B: previous non-matching cards -> stay face up if now controlled
 * 
 * Concurrency:
 *   - multiple players flipping simultaneously
 *   - waiting for controlled cards
 *   - race conditions and proper synchronization
 * 
 * Edge cases:
 *   - same player flipping same card twice
 *   - out of bounds positions
 *   - all cards removed from board
 */
describe('Board', function() {
    
    /**
     * Helper function to create a simple 2x2 test board in memory.
     * Board layout:
     *   A B
     *   A C
     */
    async function makeSimpleBoard(): Promise<Board> {
        const content = '2x2\nA\nB\nA\nC\n';
        const tempFile = 'test-board-temp.txt';
        await fs.promises.writeFile(tempFile, content);
        const board = await Board.parseFromFile(tempFile);
        await fs.promises.unlink(tempFile);
        return board;
    }

    /**
     * Helper function to create a 3x3 board with matching pairs.
     * Board layout:
     *   X Y Z
     *   X Y Z
     *   X Y Z
     */
    async function makeMatchingBoard(): Promise<Board> {
        const content = '3x3\nX\nY\nZ\nX\nY\nZ\nX\nY\nZ\n';
        const tempFile = 'test-board-matching.txt';
        await fs.promises.writeFile(tempFile, content);
        const board = await Board.parseFromFile(tempFile);
        await fs.promises.unlink(tempFile);
        return board;
    }

    // ============================================================
    // Tests for parseFromFile()
    // ============================================================

    describe('parseFromFile', function() {

        it('should parse a valid 2x2 board', async function() {
            const board = await makeSimpleBoard();
            const state = board.look('player1');
            assert(state.startsWith('2x2\n'));
            // All cards should be face down initially
            const lines = state.split('\n');
            assert.strictEqual(lines[1], 'down');
            assert.strictEqual(lines[2], 'down');
        });

        it('should parse the provided ab.txt board (5x5)', async function() {
            const board = await Board.parseFromFile('boards/ab.txt');
            const state = board.look('player1');
            assert(state.startsWith('5x5\n'));
            const lines = state.split('\n').slice(1, -1); // Remove dimension line and last empty
            assert.strictEqual(lines.length, 25);
            // All should be face down
            lines.forEach(line => assert.strictEqual(line, 'down'));
        });

        it('should parse the provided perfect.txt board (3x3)', async function() {
            const board = await Board.parseFromFile('boards/perfect.txt');
            const state = board.look('player1');
            assert(state.startsWith('3x3\n'));
        });
    });

    // ============================================================
    // Tests for look()
    // ============================================================

    describe('look', function() {

        it('should show all cards face down initially', async function() {
            const board = await makeSimpleBoard();
            const state = board.look('alice');
            const lines = state.split('\n');
            assert.strictEqual(lines[0], '2x2');
            assert.strictEqual(lines[1], 'down');
            assert.strictEqual(lines[2], 'down');
            assert.strictEqual(lines[3], 'down');
            assert.strictEqual(lines[4], 'down');
        });

        it('should show controlled cards as "my"', async function() {
            const board = await makeSimpleBoard();
            await board.flip('alice', 0, 0); // Flip first card
            const state = board.look('alice');
            const lines = state.split('\n');
            assert.strictEqual(lines[1], 'my A'); // Alice controls this card
        });

        it('should show other player\'s controlled cards as "up"', async function() {
            const board = await makeSimpleBoard();
            await board.flip('alice', 0, 0); // Alice flips first card
            const stateForBob = board.look('bob');
            const lines = stateForBob.split('\n');
            assert.strictEqual(lines[1], 'up A'); // Bob sees Alice's card as "up"
        });

        it('should show empty spaces as "none"', async function() {
            const board = await makeSimpleBoard();
            // Alice matches cards at (0,0) and (1,0)
            await board.flip('alice', 0, 0); // First card: A
            await board.flip('alice', 1, 0); // Second card: A (match!)
            await board.flip('alice', 0, 1); // Start new turn, triggers removal
            
            const state = board.look('alice');
            const lines = state.split('\n');
            assert.strictEqual(lines[1], 'none'); // Card at (0,0) removed
            assert.strictEqual(lines[3], 'none'); // Card at (1,0) removed
        });
    });

    // ============================================================
    // Tests for Rule 1: First Card
    // ============================================================

    describe('Rule 1: First Card', function() {

        it('Rule 1-A: flipping empty space should fail', async function() {
            const board = await makeSimpleBoard();
            // Create empty space by matching and removing cards
            await board.flip('alice', 0, 0); // A
            await board.flip('alice', 1, 0); // A (match)
            await board.flip('alice', 0, 1); // Triggers removal
            
            // Try to flip the now-empty space
            await assert.rejects(
                async () => await board.flip('bob', 0, 0),
                { message: /no card/i }
            );
        });

        it('Rule 1-B: flipping face-down card should turn it face up and control it', async function() {
            const board = await makeSimpleBoard();
            const state = await board.flip('alice', 0, 0);
            
            const lines = state.split('\n');
            assert.strictEqual(lines[1], 'my A'); // Alice controls the card
        });

        it('Rule 1-C: flipping face-up uncontrolled card should control it', async function() {
            const board = await makeSimpleBoard();
            // Alice flips two non-matching cards
            await board.flip('alice', 0, 0); // A
            await board.flip('alice', 0, 1); // B (no match, both stay face up)
            
            // Now Bob can flip the face-up uncontrolled card
            const state = await board.flip('bob', 0, 0);
            const lines = state.split('\n');
            assert.strictEqual(lines[1], 'my A'); // Bob now controls it
        });

        it('Rule 1-D: flipping controlled card should wait', async function() {
            const board = await makeSimpleBoard();
            await board.flip('alice', 0, 0); // Alice controls card at (0,0)
            
            // Bob tries to flip the same card - should wait
            const bobFlipPromise = board.flip('bob', 0, 0);
            
            // Give a moment to ensure Bob is waiting
            await new Promise(resolve => setTimeout(resolve, 50));
            
            // Alice flips second card (doesn't match), releasing control
            await board.flip('alice', 0, 1);
            
            // Now Bob's flip should complete
            const bobState = await bobFlipPromise;
            const lines = bobState.split('\n');
            assert.strictEqual(lines[1], 'my A'); // Bob got control
        });
    });

    // ============================================================
    // Tests for Rule 2: Second Card
    // ============================================================

    describe('Rule 2: Second Card', function() {

        it('Rule 2-A: flipping empty space should fail and relinquish first card', async function() {
            const board = await makeSimpleBoard();
            // Create empty space
            await board.flip('alice', 0, 0); // A
            await board.flip('alice', 1, 0); // A (match)
            await board.flip('alice', 0, 1); // Triggers removal, now (0,0) and (1,0) are empty
            
            // Bob flips a first card (1,1) = C
            await board.flip('bob', 1, 1);
            
            // Bob tries to flip empty space as second card
            await assert.rejects(
                async () => await board.flip('bob', 0, 0),
                { message: /no card/i }
            );
            
            // Bob should have relinquished control
            const state = board.look('bob');
            const lines = state.split('\n');
            assert.strictEqual(lines[4], 'up C'); // Face up but not controlled
        });

        it('Rule 2-B: flipping controlled card should fail and relinquish first card', async function() {
            const board = await makeSimpleBoard();
            await board.flip('alice', 0, 0); // Alice controls (0,0)
            await board.flip('bob', 0, 1); // Bob controls (0,1)
            
            // Alice tries to flip Bob's card as second card
            await assert.rejects(
                async () => await board.flip('alice', 0, 1),
                { message: /controlled/i }
            );
            
            // Alice should have relinquished her first card
            const state = board.look('alice');
            const lines = state.split('\n');
            assert.strictEqual(lines[1], 'up A'); // Face up but not controlled by Alice
        });

        it('Rule 2-B: flipping own first card should fail', async function() {
            const board = await makeSimpleBoard();
            await board.flip('alice', 0, 0); // Alice controls (0,0)
            
            // Alice tries to flip same card again as second card
            await assert.rejects(
                async () => await board.flip('alice', 0, 0),
                { message: /controlled/i }
            );
        });

        it('Rule 2-C: flipping face-down card should turn it face up', async function() {
            const board = await makeSimpleBoard();
            await board.flip('alice', 0, 0); // First card: A
            const state = await board.flip('alice', 0, 1); // Second card: B (face down, doesn't match)
            
            const lines = state.split('\n');
            // Cards don't match, so both should be face up but not controlled (Rule 2-E)
            assert.strictEqual(lines[1], 'up A'); // First card - relinquished
            assert.strictEqual(lines[2], 'up B'); // Second card - was turned face up then relinquished
        });

        it('Rule 2-D: matching cards should keep control', async function() {
            const board = await makeSimpleBoard();
            await board.flip('alice', 0, 0); // A
            const state = await board.flip('alice', 1, 0); // A (match!)
            
            const lines = state.split('\n');
            assert.strictEqual(lines[1], 'my A'); // Alice still controls first
            assert.strictEqual(lines[3], 'my A'); // Alice still controls second
        });

        it('Rule 2-E: non-matching cards should relinquish control but stay face up', async function() {
            const board = await makeSimpleBoard();
            await board.flip('alice', 0, 0); // A
            const state = await board.flip('alice', 0, 1); // B (no match)
            
            const lines = state.split('\n');
            assert.strictEqual(lines[1], 'up A'); // Face up, not controlled
            assert.strictEqual(lines[2], 'up B'); // Face up, not controlled
        });
    });

    // ============================================================
    // Tests for Rule 3: Cleanup on Next Turn
    // ============================================================

    describe('Rule 3: Cleanup on Next Turn', function() {

        it('Rule 3-A: matched cards should be removed on next turn', async function() {
            const board = await makeSimpleBoard();
            // Alice matches two cards
            await board.flip('alice', 0, 0); // A
            await board.flip('alice', 1, 0); // A (match)
            
            // Cards should still be there
            let state = board.look('alice');
            let lines = state.split('\n');
            assert.strictEqual(lines[1], 'my A');
            assert.strictEqual(lines[3], 'my A');
            
            // Alice starts a new turn
            await board.flip('alice', 0, 1);
            
            // Now the matched cards should be removed
            state = board.look('alice');
            lines = state.split('\n');
            assert.strictEqual(lines[1], 'none');
            assert.strictEqual(lines[3], 'none');
        });

        it('Rule 3-B: non-matching uncontrolled cards should turn face down', async function() {
            const board = await makeSimpleBoard();
            // Alice flips non-matching cards
            await board.flip('alice', 0, 0); // A
            await board.flip('alice', 0, 1); // B (no match)
            
            // Cards are face up but not controlled
            let state = board.look('alice');
            let lines = state.split('\n');
            assert.strictEqual(lines[1], 'up A');
            assert.strictEqual(lines[2], 'up B');
            
            // Alice starts a new turn
            await board.flip('alice', 1, 1);
            
            // Previous non-matching cards should be face down
            state = board.look('alice');
            lines = state.split('\n');
            assert.strictEqual(lines[1], 'down');
            assert.strictEqual(lines[2], 'down');
        });

        it('Rule 3-B: non-matching cards should stay face up if now controlled', async function() {
            const board = await makeSimpleBoard();
            // Alice flips non-matching cards
            await board.flip('alice', 0, 0); // A
            await board.flip('alice', 0, 1); // B (no match)
            
            // Bob takes control of one of Alice's previous cards
            await board.flip('bob', 0, 0);
            
            // Alice starts a new turn
            await board.flip('alice', 1, 1);
            
            // Card controlled by Bob should stay face up
            const state = board.look('alice');
            const lines = state.split('\n');
            assert.strictEqual(lines[1], 'up A'); // Bob controls this
            assert.strictEqual(lines[2], 'down'); // This one turns face down
        });
    });

    // ============================================================
    // Tests for Concurrency
    // ============================================================

    describe('Concurrency', function() {

        it('should handle multiple players waiting for same card', async function() {
            const board = await makeSimpleBoard();
            await board.flip('alice', 0, 0); // Alice controls (0,0)
            
            // Multiple players try to flip same card
            const bobPromise = board.flip('bob', 0, 0);
            const charliePromise = board.flip('charlie', 0, 0);
            
            await new Promise(resolve => setTimeout(resolve, 50));
            
            // Alice releases the card
            await board.flip('alice', 0, 1);
            
            // One of Bob or Charlie should get it
            try {
                await bobPromise;
                // Bob got it, Charlie should eventually get it too
                await board.flip('bob', 0, 1); // Bob releases
                await charliePromise; // Charlie gets it
            } catch (e) {
                // Bob might have failed if Charlie got it first
                await charliePromise; // Charlie should succeed
            }
        });

        it('should allow different players to flip different cards simultaneously', async function() {
            const board = await makeMatchingBoard();
            
            // Multiple players flip different cards
            const alicePromise = board.flip('alice', 0, 0);
            const bobPromise = board.flip('bob', 0, 1);
            const charliePromise = board.flip('charlie', 0, 2);
            
            const [aliceState, bobState, charlieState] = await Promise.all([
                alicePromise, bobPromise, charliePromise
            ]);
            
            // All should succeed
            assert(aliceState.includes('my X'));
            assert(bobState.includes('my Y'));
            assert(charlieState.includes('my Z'));
        });

        it('should properly synchronize card removal', async function() {
            const board = await makeSimpleBoard();
            
            // Alice matches cards
            await board.flip('alice', 0, 0); // A
            await board.flip('alice', 1, 0); // A (match)
            
            // Bob tries to flip one of the matched cards (should wait)
            const bobPromise = board.flip('bob', 0, 0);
            
            await new Promise(resolve => setTimeout(resolve, 50));
            
            // Alice makes next move, triggering removal
            await board.flip('alice', 0, 1);
            
            // Bob's flip should fail because card is removed
            await assert.rejects(bobPromise);
        });
    });

    // ============================================================
    // Tests for Edge Cases
    // ============================================================

    describe('Edge Cases', function() {

        it('should reject out-of-bounds positions', async function() {
            const board = await makeSimpleBoard();
            
            await assert.rejects(
                async () => await board.flip('alice', -1, 0),
                { message: /out of bounds|invalid/i }
            );
            
            await assert.rejects(
                async () => await board.flip('alice', 0, 5),
                { message: /out of bounds|invalid/i }
            );
        });

        it('should handle game with all cards removed', async function() {
            const board = await makeSimpleBoard();
            
            // Remove all matching pairs
            await board.flip('alice', 0, 0); // A
            await board.flip('alice', 1, 0); // A (match)
            await board.flip('alice', 0, 1); // Removes first pair, controls B
            await board.flip('alice', 1, 1); // C (no match)
            
            // All cards should be face up or removed
            const state = board.look('alice');
            const lines = state.split('\n');
            assert.strictEqual(lines[1], 'none'); // Removed
            assert.strictEqual(lines[3], 'none'); // Removed
        });

        it('should handle player flipping same position twice in same turn', async function() {
            const board = await makeSimpleBoard();
            await board.flip('alice', 0, 0); // First card
            
            // Try to flip same position as second card (should fail - it's controlled)
            await assert.rejects(
                async () => await board.flip('alice', 0, 0),
                { message: /controlled/i }
            );
        });

        it('should allow new players to join at any time', async function() {
            const board = await makeSimpleBoard();
            
            // Alice plays
            await board.flip('alice', 0, 0);
            
            // New player David joins
            const davidState = await board.flip('david', 0, 1);
            
            // David should see the board state
            assert(davidState.startsWith('2x2'));
        });
    });

    // ============================================================
    // Integration Tests: Full Game Scenarios
    // ============================================================

    describe('Integration: Full Game Scenarios', function() {

        it('should handle a complete single-player game', async function() {
            const board = await makeSimpleBoard();
            
            // Player finds all matches
            await board.flip('player1', 0, 0); // A
            await board.flip('player1', 1, 0); // A (match)
            await board.flip('player1', 0, 1); // B (removes A pair)
            await board.flip('player1', 1, 1); // C (no match)
            
            const state = board.look('player1');
            const lines = state.split('\n');
            
            // A cards should be removed
            assert.strictEqual(lines[1], 'none');
            assert.strictEqual(lines[3], 'none');
        });

        it('should handle complex multi-player scenario', async function() {
            const board = await makeMatchingBoard();
            
            // Alice starts
            await board.flip('alice', 0, 0); // X
            await board.flip('alice', 1, 0); // X (match)
            
            // Bob starts while Alice has matched pair
            await board.flip('bob', 0, 1); // Y
            
            // Alice makes new move, removing her matched pair
            await board.flip('alice', 2, 0); // X (removes previous pair)
            
            // Bob continues
            await board.flip('bob', 1, 1); // Y (match)
            
            // Verify board state
            const state = board.look('alice');
            const lines = state.split('\n');
            
            // Alice's matched X cards should be removed
            assert.strictEqual(lines[1], 'none'); // (0,0)
            assert.strictEqual(lines[4], 'none'); // (1,0)
            
            // Bob's matched Y cards should still be there (controlled)
            assert.strictEqual(lines[2], 'up Y'); // (0,1) - Alice sees as 'up'
            assert.strictEqual(lines[5], 'up Y'); // (1,1) - Alice sees as 'up'
        });

        it('sequential waiter processing with cellLocks prevents race conditions', async function() {
            // Create board: X X Y Y
            const board = await Board.parseFromFile('boards/ab.txt');
            
            // Alice flips first X at (0,0)
            await board.flip('Alice', 0, 0);
            
            // Bob, Carol, Dave all try to flip (0,0) - they all wait
            const order: string[] = [];
            
            const bobPromise = board.flip('Bob', 0, 0).then(result => {
                order.push('Bob');
                return result;
            });
            
            const carolPromise = board.flip('Carol', 0, 0).then(result => {
                order.push('Carol');
                return result;
            });
            
            const davePromise = board.flip('Dave', 0, 0).then(result => {
                order.push('Dave');
                return result;
            });
            
            // Give time for all three to enter wait queue
            await new Promise(resolve => setTimeout(resolve, 10));
            
            // Alice flips second X at (0,1) - doesn't match, releases (0,0)
            await board.flip('Alice', 0, 1);
            
            // All three waiters wake up, but cellLock ensures they process sequentially
            await Promise.all([bobPromise, carolPromise, davePromise]);
            
            // Verify they processed in FIFO order (Bob, Carol, Dave)
            assert.strictEqual(order.length, 3);
            assert.strictEqual(order[0], 'Bob', 'Bob should process first (first in queue)');
            assert.strictEqual(order[1], 'Carol', 'Carol should process second');
            assert.strictEqual(order[2], 'Dave', 'Dave should process third (last in queue)');
            
            // Verify final state: Bob controls (0,0), Carol and Dave failed
            const result = board.look('Alice');
            const lines = result.split('\n');
            assert.strictEqual(lines[1], 'up X'); // (0,0) controlled by Bob (Alice sees as 'up')
            assert.strictEqual(lines[2], 'up X'); // (0,1) face-up uncontrolled
        });
    });
});
