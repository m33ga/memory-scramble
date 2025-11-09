/* Copyright (c) 2021-25 MIT 6.102/6.031 course staff, all rights reserved.
 * Redistribution of original or derived work requires permission of course staff.
 */

import assert from 'node:assert';
import { Board } from './board.js';

/**
 * Example code for simulating a game.
 * 
 * PS4 instructions: you may use, modify, or remove this file,
 *   completing it is recommended but not required.
 * 
 * @throws Error if an error occurs reading or parsing the board
 */
async function simulationMain(): Promise<void> {
    const filename = process.argv[2] ?? 'boards/ab.txt';
    const players = Number(process.argv[3] ?? 3);
    const tries = Number(process.argv[4] ?? 50);
    const maxDelayMilliseconds = Number(process.argv[5] ?? 200);

    const board: Board = await Board.parseFromFile(filename);

    // Determine board size from the look() header "RxC"
    const header = (board.look('sim').split(/\r?\n/)[0] ?? '');
    const dims = header.match(/^(\d+)x(\d+)$/);
    if (!dims) throw new Error('invalid board header');
    const rows = Number(dims[1]);
    const cols = Number(dims[2]);

    console.log(`simulation: file=${filename} players=${players} tries=${tries} maxDelay=${maxDelayMilliseconds}ms rows=${rows} cols=${cols}`);

    // start up players concurrently
    const playerPromises: Array<Promise<void>> = [];
    for (let ii = 0; ii < players; ++ii) {
        playerPromises.push(player(ii));
    }

    // wait for all players to finish
    await Promise.all(playerPromises);
    console.log('simulation: finished');

    /** @param playerNumber player to simulate */
    async function player(playerNumber: number): Promise<void> {
        const id = `p${playerNumber}`;

        for (let jj = 0; jj < tries; ++jj) {
            try {
                // random delay before attempting first flip
                await timeout(Math.random() * maxDelayMilliseconds);

                const r1 = randomInt(rows);
                const c1 = randomInt(cols);

                try {
                    console.log(`[${id}] attempt ${jj + 1}/${tries}: flipping first card at (${r1},${c1})`);
                    // attempt first flip (may wait if controlled)
                    await board.flip(id, r1, c1);
                    console.log(`[${id}] V first card at (${r1},${c1}) flipped successfully`);
                    
                    // small pause before second flip
                    await timeout(Math.random() * maxDelayMilliseconds);

                    // pick a different position for second flip
                    let r2 = randomInt(rows);
                    let c2 = randomInt(cols);
                    // ensure not the same as first
                    while (r2 === r1 && c2 === c1) {
                        r2 = randomInt(rows);
                        c2 = randomInt(cols);
                    }

                    try {
                        console.log(`[${id}] flipping second card at (${r2},${c2})`);
                        await board.flip(id, r2, c2);
                        console.log(`[${id}] V second card at (${r2},${c2}) flipped successfully`);
                    } catch (err) {
                        const message = err instanceof Error ? err.message : String(err);
                        console.log(`[${id}] X second flip failed at (${r2},${c2}): ${message}`);
                    }
                } catch (err) {
                    const message = err instanceof Error ? err.message : String(err);
                    console.log(`[${id}] X first flip failed at (${r1},${c1}): ${message}`);
                }
            } catch (err) {
                console.error(`[${id}] unexpected error:`, err);
            }
        }
        console.log(`[${id}] finished all ${tries} attempts`);
    }
}

/**
 * Random positive integer generator
 * 
 * @param max a positive integer which is the upper bound of the generated number
 * @returns a random integer >= 0 and < max
 */
function randomInt(max: number): number {
    return Math.floor(Math.random() * max);
}


/**
 * @param milliseconds duration to wait
 * @returns a promise that fulfills no less than `milliseconds` after timeout() was called
 */
async function timeout(milliseconds: number): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, milliseconds);
    return promise;
}

void simulationMain();
