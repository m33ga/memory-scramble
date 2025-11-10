/* Copyright (c) 2021-25 MIT 6.102/6.031 course staff, all rights reserved.
 * Redistribution of original or derived work requires permission of course staff.
 */

import assert from 'node:assert';
import fs from 'node:fs';

/**
 * Simple async mutex for serializing concurrent operations.
 * Ensures that only one operation holds the lock at a time.
 * 
 * Representation invariant:
 *   - if locked is true, at most one caller is executing in the critical section
 *   - waiters contains resolve callbacks for callers waiting to acquire the lock
 *   - waiters are served in FIFO order
 * 
 * Safety from rep exposure:
 *   - all fields are private
 *   - waiters array is never exposed to clients
 *   - no mutable objects are returned
 */
class Mutex {
    private locked = false;
    private readonly waiters: Array<() => void> = [];

    /**
     * Acquire the lock. If already locked, waits until released.
     */
    async lock(): Promise<void> {
        if (!this.locked) {
            this.locked = true;
            return;
        }
        await new Promise<void>(resolve => this.waiters.push(resolve));
    }

    /**
     * Release the lock and wake the next waiter.
     */
    unlock(): void {
        if (this.waiters.length > 0) {
            const next = this.waiters.shift()!;
            next(); // Wake next waiter, they now hold the lock
        } else {
            this.locked = false;
        }
    }
}

/**
 * Represents the state of a card at a specific position on the board.
 */
type CardState = 
    | { status: 'none' } // no card at this position
    | { status: 'down' } // face-down card
    | { status: 'up', card: string, controller: string | undefined }; // face-up card, optionally controlled by a player

/**
 * Represents a player's state in the game.
 */
type PlayerState = 
    | { phase: 'none' } // player has no cards controlled
    | { phase: 'first', row: number, col: number, card: string } // player controls first card
    | { phase: 'matched', row1: number, col1: number, row2: number, col2: number, card: string }; // player matched two cards

/**
 * Mutable Memory Scramble game board.
 * 
 * Represents a grid of card spaces where players can flip cards to find matching pairs.
 * Multiple players can interact with the board concurrently.
 * 
 * The board tracks:
 * - The grid of cards and their current states (face-up/down, empty)
 * - Which players control which cards
 * - The progression of each player through the game rules
 */
export class Board {

    private readonly rows: number;
    private readonly cols: number;
    // grid[row][col] represents the card content or undefined if space is empty
    private readonly grid: Array<Array<string | undefined>>;
    // states[row][col] represents the current state of each position
    private readonly states: Array<Array<CardState>>;
    // maps player ID to their current game state
    private readonly players: Map<string, PlayerState>;
    // maps position to list of waiting players who want to control that card
    private readonly waitQueue: Map<string, Array<{ resolve: () => void, reject: (err: Error) => void }>>;
    // maps position to the player who most recently revealed this face-up uncontrolled card
    private readonly revealedBy: Map<string, string>;
    // watchers waiting for the next board change. Each watcher resolves with the
    // board state (as returned by look(playerId)) for the watching player.
    private readonly watchers: Array<{ playerId: string, resolve: (s: string) => void, reject: (err: Error) => void }>;
    // per-cell mutex to prevent race conditions when accessing individual cells
    private readonly cellMutexes: Map<string, Mutex> = new Map();

    // Abstraction function:
    //   AF(rows, cols, grid, states, players, waitQueue, revealedBy, watchers, cellMutexes) = 
    //     a Memory Scramble game board with rows x cols spaces, where:
    //     - grid[r][c] contains the card string at position (r, c) or undefined if removed
    //     - states[r][c] represents whether the card at (r, c) is face-down, face-up 
    //       (and if so, which player controls it), or empty
    //     - players maps each player ID to their current state: no cards controlled,
    //       controlling first card, or matched pair
    //     - waitQueue tracks players waiting to control specific cards
    //     - revealedBy tracks which player most recently revealed each face-up uncontrolled card
    //     - watchers contains callbacks for clients waiting for the next board change
    //     - cellMutexes ensures operations on each cell execute atomically (no interleaving per cell)
    //
    // Representation invariant:
    //   - rows > 0 and cols > 0
    //   - grid.length == rows and for all i, grid[i].length == cols
    //   - states.length == rows and for all i, states[i].length == cols
    //   - for all r,c: if grid[r][c] is undefined, then states[r][c].status == 'none'
    //   - for all r,c: if grid[r][c] is defined, then states[r][c].status is 'down' or 'up'
    //   - for all r,c: if states[r][c].status == 'up' and controller is defined, then that
    //     player exists in players and controls a card at (r, c)
    //   - for all player p in players: if p.phase == 'first', then states[p.row][p.col].status == 'up'
    //     and states[p.row][p.col].controller == p's ID
    //   - for all player p in players: if p.phase == 'matched', then both positions have status 'up'
    //     and controller == p's ID
    //   - no two players control the same card
    //   - card strings are non-empty and contain no whitespace or newlines
    //   - for all keys in revealedBy: position has a face-up uncontrolled card on the board
    //
    // Safety from rep exposure:
    //   - rows, cols are immutable primitives
    //   - grid, states, players, waitQueue, revealedBy, watchers, cellMutexes are private and readonly references
    //   - all public methods return defensive copies (strings) or immutable values
    //   - CardState and PlayerState are internal types not exposed to clients
    //   - no references to mutable internal data structures are returned to clients
    //   - cellMutexes prevent concurrent modifications to same cell that could expose inconsistent state

    /**
     * Creates a new Board with the specified dimensions and card layout.
     * 
     * @param rows number of rows, must be > 0
     * @param cols number of columns, must be > 0
     * @param cards array of card strings in row-major order, length must equal rows * cols
     * @throws Error if dimensions are invalid or cards array has wrong length
     */
    private constructor(rows: number, cols: number, cards: Array<string>) {
        assert(rows > 0 && cols > 0, 'dimensions must be positive');
        assert(cards.length === rows * cols, 'cards array must match board dimensions');
        
        this.rows = rows;
        this.cols = cols;
        this.grid = [];
        this.states = [];
        this.players = new Map();
        this.waitQueue = new Map();
        this.revealedBy = new Map();
        this.watchers = [];
        
        // Initialize grid and states
        for (let r = 0; r < rows; r++) {
            this.grid[r] = [];
            this.states[r] = [];
            for (let c = 0; c < cols; c++) {
                const idx = r * cols + c;
                const card = cards[idx];
                assert(card !== undefined);
                this.grid[r]![c] = card;
                this.states[r]![c] = { status: 'down' };
            }
        }
        
        this.checkRep();
    }

    /**
     * Make a new board by parsing a file.
     * 
     * PS4 instructions: the specification of this method may not be changed.
     * 
     * @param filename path to game board file
     * @returns a new board with the size and cards from the file
     * @throws Error if the file cannot be read or is not a valid game board
     */
    public static async parseFromFile(filename: string): Promise<Board> {
        const content = await fs.promises.readFile(filename, 'utf-8');
        const lines = content.split(/\r?\n/);
        
        // Parse first line: "ROWSxCOLS"
        if (lines.length < 1 || lines[0] === undefined) {
            throw new Error('empty file');
        }
        
        const dimensionMatch = lines[0].match(/^(\d+)x(\d+)$/);
        if (!dimensionMatch || dimensionMatch[1] === undefined || dimensionMatch[2] === undefined) {
            throw new Error('invalid dimension format');
        }
        
        const rows = parseInt(dimensionMatch[1]);
        const cols = parseInt(dimensionMatch[2]);
        
        if (rows <= 0 || cols <= 0) {
            throw new Error('dimensions must be positive');
        }
        
        const expectedCards = rows * cols;
        const cards: Array<string> = [];
        
        // Parse card lines
        for (let i = 1; i <= expectedCards; i++) {
            if (i >= lines.length) {
                throw new Error(`expected ${expectedCards} cards, found ${i - 1}`);
            }
            
            const card = lines[i];
            // Card must be non-empty and contain no whitespace
            if (!card || card.length === 0 || /\s/.test(card)) {
                throw new Error(`invalid card at line ${i + 1}`);
            }
            
            cards.push(card);
        }
        
        if (cards.length !== expectedCards) {
            throw new Error(`expected ${expectedCards} cards, found ${cards.length}`);
        }
        
        return new Board(rows, cols, cards);
    }

    /**
     * Get or create the mutex for a specific cell.
     * 
     * @param row the row of the cell
     * @param col the column of the cell
     * @returns the mutex for that cell
     */
    private getCellMutex(row: number, col: number): Mutex {
        const key = `${row},${col}`;
        let mutex = this.cellMutexes.get(key);
        if (!mutex) {
            mutex = new Mutex();
            this.cellMutexes.set(key, mutex);
        }
        return mutex;
    }

    /**
     * Check the representation invariant.
     */
    private checkRep(): void {
        assert(this.rows > 0 && this.cols > 0, 'dimensions must be positive');
        assert(this.grid.length === this.rows, 'grid must have correct number of rows');
        assert(this.states.length === this.rows, 'states must have correct number of rows');
        
        for (let r = 0; r < this.rows; r++) {
            const gridRow = this.grid[r];
            const stateRow = this.states[r];
            assert(gridRow !== undefined, 'grid row must exist');
            assert(stateRow !== undefined, 'state row must exist');
            assert(gridRow.length === this.cols, 'grid row must have correct number of columns');
            assert(stateRow.length === this.cols, 'states row must have correct number of columns');
            
            for (let c = 0; c < this.cols; c++) {
                const card = gridRow[c];
                const state = stateRow[c];
                assert(state !== undefined, 'state must exist');
                
                if (card === undefined) {
                    assert(state.status === 'none', 'empty space must have none status');
                } else {
                    assert(state.status === 'down' || state.status === 'up', 'card must be down or up');
                    assert(card.length > 0 && !/\s/.test(card), 'card must be non-empty with no whitespace');
                }
            }
        }
    }

    /**
     * Get the current state of the board from a player's perspective.
     * 
     * @param playerId the ID of the player viewing the board
     * @returns a string representation of the board state in the protocol format
     */
    public look(playerId: string): string {
        this.checkRep();
        
        let result = `${this.rows}x${this.cols}\n`;
        
        for (let r = 0; r < this.rows; r++) {
            for (let c = 0; c < this.cols; c++) {
                const state = this.states[r]?.[c];
                assert(state !== undefined);
                
                if (!(state) || state.status === 'none') {
                    result += 'none\n';
                } else if (state.status === 'down') {
                    result += 'down\n';
                } else {
                    // status === 'up'
                    const card = this.grid[r]?.[c];
                    assert(card !== undefined);
                    
                    if (state.controller === playerId) {
                        result += `my ${card}\n`;
                    } else {
                        result += `up ${card}\n`;
                    }
                }
            }
        }
        
        this.checkRep();
        return result;
    }

    /**
     * Attempt to flip a card at the given position for a player.
     * Follows the game rules for flipping first and second cards.
     * 
     * @param playerId the ID of the player making the flip
     * @param row the row of the card to flip
     * @param col the column of the card to flip
     * @returns a promise that resolves to the board state after the flip, or rejects if the flip fails
     */
    public async flip(playerId: string, row: number, col: number): Promise<string> {
        this.checkRep();
        
        if (row < 0 || row >= this.rows || col < 0 || col >= this.cols) {
            throw new Error('position out of bounds');
        }
        
        // Initialize player state if needed
        if (!this.players.has(playerId)) {
            this.players.set(playerId, { phase: 'none' });
        }
        
        let playerState = this.players.get(playerId)!;
        
        // Handle previous turn cleanup (rules 3-A and 3-B)
        let hasCleanup = false;
        if (playerState.phase === 'matched') {
            // Rule 3-A: remove matched cards
            const row1 = playerState.row1;
            const col1 = playerState.col1;
            const row2 = playerState.row2;
            const col2 = playerState.col2;
            
            const gridRow1 = this.grid[row1];
            const stateRow1 = this.states[row1];
            const gridRow2 = this.grid[row2];
            const stateRow2 = this.states[row2];
            assert(gridRow1 !== undefined && stateRow1 !== undefined);
            assert(gridRow2 !== undefined && stateRow2 !== undefined);
            
            gridRow1[col1] = undefined;
            stateRow1[col1] = { status: 'none' };
            gridRow2[col2] = undefined;
            stateRow2[col2] = { status: 'none' };
            this.players.set(playerId, { phase: 'none' });
            playerState = { phase: 'none' }; // Update local variable
            
            // Notify waiting players about changes
            this.notifyWaiters(row1, col1);
            this.notifyWaiters(row2, col2);
            // Delay watcher notification until after the new flip
            hasCleanup = true;
        }

        if (playerState.phase === 'none') {
            // Rule 3-B: Turn down this player's uncontrolled face-up cards from previous turn
            let hasTurnDown = false;
            for (let r = 0; r < this.rows; r++) {
                for (let c = 0; c < this.cols; c++) {
                    const key = `${r},${c}`;
                    const state = this.states[r]?.[c];
                    const card = this.grid[r]?.[c];

                    // Only turn down cards that:
                    // 1. Still exist on the board
                    // 2. Are face up
                    // 3. Are not controlled
                    // 4. Were revealed by THIS player
                    if (state !== undefined && card !== undefined && 
                        state.status === 'up' && state.controller === undefined &&
                        this.revealedBy.get(key) === playerId) {
                        const stateRow = this.states[r];
                        assert(stateRow !== undefined);
                        stateRow[c] = { status: 'down' };
                        this.revealedBy.delete(key);
                        hasTurnDown = true;
                    }
                }
            }

            // If cleanup happened, batch it with the new flip into one notification
            const batchNotify = hasCleanup || hasTurnDown;

            // Check if target card changes from down to up
            const wasFaceDown = this.states[row]?.[col]?.status === 'down';

            // Flip first card (skip notification if we're batching)
            // If we performed cleanup and the target card is currently controlled
            // by someone else, flipFirst will wait. In that case we MUST notify
            // watchers immediately about the cleanup so other clients see the
            // removal/turn-down even while this call waits for the card.
            const targetState = this.states[row]?.[col];
            const willWait = targetState !== undefined && targetState.status === 'up' && targetState.controller !== undefined && targetState.controller !== playerId;
            if (batchNotify && willWait) {
                // notify now about cleanup before possibly block waiting
                this.fireWatchers();
            }

            const result = await this.flipFirst(playerId, row, col, batchNotify);

            // Notify watchers once for all changes (cleanup + new flip)
            const nowFaceUp = this.states[row]?.[col]?.status === 'up';
            if (batchNotify || (wasFaceDown && nowFaceUp)) {
                this.fireWatchers();
            }

            return result;
        } else {
            // Trying to flip SECOND card
            const m = this.getCellMutex(row, col);
            await m.lock();
            try {
                return await this.flipSecond(playerId, row, col);
            } finally {
                m.unlock();
            }
        }
    }

    /**
     * Flip the first card for a player.
     * 
     * @param playerId the player ID
     * @param row the row of the card
     * @param col the column of the card
     * @param skipNotify if true, don't notify watchers (caller will do it)
     * @returns board state after flip
     */
    private async flipFirst(playerId: string, row: number, col: number, skipNotify: boolean = false): Promise<string> {
        const m = this.getCellMutex(row, col);
        await m.lock();
        
        let lockHeld = true;
        try {
            const state = this.states[row]?.[col];
            assert(state !== undefined);
            
            // Rule 1-A: no card there
            if (!(state) || state.status === 'none') {
                throw new Error('no card at position');
            }
            
            const card = this.grid[row]?.[col];
            assert(card !== undefined);
            
            // Rule 1-B: card is face down
            if (state.status === 'down') {
                const stateRow = this.states[row];
                assert(stateRow !== undefined);
                stateRow[col] = { status: 'up', card, controller: playerId };
                this.players.set(playerId, { phase: 'first', row, col, card });
                // A card turned face up is a board change
                if (!skipNotify) this.fireWatchers();
                this.checkRep();
                return this.look(playerId);
            }
            
            // Rule 1-C: card is face up but not controlled
            if (state.status === 'up' && state.controller === undefined) {
                const stateRow = this.states[row];
                assert(stateRow !== undefined);
                stateRow[col] = { status: 'up', card, controller: playerId };
                // This player is now taking control, so update who revealed it
                this.revealedBy.set(`${row},${col}`, playerId);
                this.players.set(playerId, { phase: 'first', row, col, card });
                this.checkRep();
                return this.look(playerId);
            }
            
            // Rule 1-D: card is face up and controlled by another player - wait
            if (state.status === 'up' && state.controller !== undefined && state.controller !== playerId) {
                // CRITICAL: Release lock before waiting to avoid deadlock
                m.unlock();
                lockHeld = false;
                await this.waitForCard(row, col);
                // After waiting, retry from the beginning (will re-acquire lock)
                return this.flipFirst(playerId, row, col, skipNotify);
            }
            
            // Card is already controlled by this player (shouldn't happen in normal gameplay)
            const stateRow = this.states[row];
            assert(stateRow !== undefined);
            stateRow[col] = { status: 'up', card, controller: playerId };
            this.players.set(playerId, { phase: 'first', row, col, card });
            this.checkRep();
            return this.look(playerId);
        } finally {
            // Only unlock if we still hold the lock
            if (lockHeld) {
                m.unlock();
            }
        }
    }

    /**
     * Flip the second card for a player.
     * 
     * @param playerId the player ID
     * @param row the row of the card
     * @param col the column of the card
     * @returns board state after flip
     */
    private async flipSecond(playerId: string, row: number, col: number): Promise<string> {
        const playerState = this.players.get(playerId)!;
        assert(playerState.phase === 'first');
        
        if (playerState.phase !== 'first') {
            throw new Error('player must be in first phase');
        }

        const firstCard = playerState.card;
        const firstRow = playerState.row;
        const firstCol = playerState.col;
    
        const state = this.states[row]?.[col];
        assert(state !== undefined);
        
        // Rule 2-A: no card there
        if (!(state) || state.status === 'none') {
            // Relinquish control of first card
            const firstStateRow = this.states[firstRow];
            assert(firstStateRow !== undefined);
            firstStateRow[firstCol] = { status: 'up', card: firstCard, controller: undefined };
            this.revealedBy.set(`${firstRow},${firstCol}`, playerId);
            this.players.set(playerId, { phase: 'none' });
            this.notifyWaiters(firstRow, firstCol);
            
            this.checkRep();
            throw new Error('no card at position');
        }
        
        // Rule 2-B: card is face up and controlled by any player (including self)
        if (state.status === 'up' && state.controller !== undefined) {
            // Relinquish control of first card
            const firstStateRow = this.states[firstRow];
            assert(firstStateRow !== undefined);
            firstStateRow[firstCol] = { status: 'up', card: firstCard, controller: undefined };
            this.revealedBy.set(`${firstRow},${firstCol}`, playerId);
            this.players.set(playerId, { phase: 'none' });
            this.notifyWaiters(firstRow, firstCol);
            
            this.checkRep();
            throw new Error('card is controlled');
        }
        
        const secondCard = this.grid[row]?.[col];
        assert(secondCard !== undefined);
        
        // Rule 2-C: card is face down, turn it face up
        if (state.status === 'down') {
            const stateRow = this.states[row];
            assert(stateRow !== undefined);
            stateRow[col] = { status: 'up', card: secondCard, controller: undefined };
            // turning a card face-up is a board change
            this.fireWatchers();
        }
        
        // Rule 2-D: cards match
        if (firstCard === secondCard) {
            const stateRow = this.states[row];
            assert(stateRow !== undefined);
            stateRow[col] = { status: 'up', card: secondCard, controller: playerId };
            this.players.set(playerId, { 
                phase: 'matched', 
                row1: firstRow, 
                col1: firstCol, 
                row2: row, 
                col2: col,
                card: firstCard 
            });
            this.checkRep();
            return this.look(playerId);
        }
        
        // Rule 2-E: cards don't match, relinquish control
        const firstStateRow = this.states[firstRow];
        const secondStateRow = this.states[row];
        assert(firstStateRow !== undefined && secondStateRow !== undefined);
        firstStateRow[firstCol] = { status: 'up', card: firstCard, controller: undefined };
        secondStateRow[col] = { status: 'up', card: secondCard, controller: undefined };
        this.revealedBy.set(`${firstRow},${firstCol}`, playerId);
        this.revealedBy.set(`${row},${col}`, playerId);
        this.players.set(playerId, { phase: 'none' });
        this.fireWatchers();
        this.notifyWaiters(firstRow, firstCol);
        this.notifyWaiters(row, col);
        
        this.checkRep();
        return this.look(playerId);
    }

    /**
     * Wait for a card to become available (not controlled by another player).
     * 
     * @param row the row of the card
     * @param col the column of the card
     * @returns a promise that resolves when the card becomes available
     */
    private async waitForCard(row: number, col: number): Promise<void> {
        const key = `${row},${col}`;
        const { promise, resolve, reject } = Promise.withResolvers<void>();

        if (!this.waitQueue.has(key)) {
            this.waitQueue.set(key, []);
        }
        this.waitQueue.get(key)!.push({ resolve, reject });

        await promise;
    }

    /**
     * Notify waiting players that a card is now available.
     * 
     * @param row the row of the card
     * @param col the column of the card
     */
    private notifyWaiters(row: number, col: number): void {
        const key = `${row},${col}`;
        const waiters = this.waitQueue.get(key);
        
        if (waiters && waiters.length > 0) {
            for (const waiter of waiters) {
                waiter.resolve();
            }
            this.waitQueue.delete(key);
        }
    }

    /**
     * Notify all pending watchers that the board changed. Each watcher
     * receives the current board state as a string produced by look(playerId).
     */
    private fireWatchers(): void {
        if (this.watchers.length === 0) return;

        const toNotify = this.watchers.splice(0, this.watchers.length);
        for (const w of toNotify) {
            try {
                w.resolve(this.look(w.playerId));
            } catch (err) {
                w.reject(err instanceof Error ? err : new Error(String(err)));
            }
        }
    }

    /**
     * Wait until the board next changes, then resolve with the board state for
     * the given player.
     */
    public async watch(playerId: string): Promise<string> {
        const { promise, resolve, reject } = Promise.withResolvers<string>();
        this.watchers.push({ playerId, resolve, reject });
        return promise;
    }

    /**
     * Apply a transformation function to all cards on the board.
     *
     * The transformation does not affect card state (face-up/down, controlled/not).
     * Cards that have been removed from the board are not transformed.
     *
     * @param playerId identifier of player
     * @param f transformation function mapping old card string to new card string
     * @returns a promise that resolves to the board state for the given player after transformation
     */
    public async map(playerId: string, f: (card: string) => Promise<string>): Promise<string> {
        this.checkRep();
        
        // collect all unique card strings currently on the board
        const uniqueCards = new Set<string>();
        for (let r = 0; r < this.rows; r++) {
            for (let c = 0; c < this.cols; c++) {
                const card = this.grid[r]?.[c];
                if (card !== undefined) {
                    uniqueCards.add(card);
                }
            }
        }
        
        // transform each unique card
        const transformations = new Map<string, string>();
        for (const card of uniqueCards) {
            const transformed = await f(card);
            transformations.set(card, transformed);
        }
        
        // atomically apply all transformations to the board
        let hasChanges = false;
        for (let r = 0; r < this.rows; r++) {
            for (let c = 0; c < this.cols; c++) {
                const card = this.grid[r]?.[c];
                if (card !== undefined) {
                    const newCard = transformations.get(card);
                    if (newCard !== undefined && newCard !== card) {
                        const gridRow = this.grid[r];
                        assert(gridRow !== undefined);
                        gridRow[c] = newCard;
                        
                        // Update state if card is face-up
                        const state = this.states[r]?.[c];
                        if (state !== undefined && state.status === 'up') {
                            const stateRow = this.states[r];
                            assert(stateRow !== undefined);
                            stateRow[c] = { status: 'up', card: newCard, controller: state.controller };
                        }
                        
                        // Update player state if they control this card
                        for (const [pid, pstate] of this.players.entries()) {
                            if (pstate.phase === 'first' && pstate.row === r && pstate.col === c) {
                                this.players.set(pid, { ...pstate, card: newCard });
                            } else if (pstate.phase === 'matched') {
                                if (pstate.row1 === r && pstate.col1 === c) {
                                    // Both matched cards have same string, so update both
                                    this.players.set(pid, { ...pstate, card: newCard });
                                } else if (pstate.row2 === r && pstate.col2 === c) {
                                    this.players.set(pid, { ...pstate, card: newCard });
                                }
                            }
                        }
                        
                        hasChanges = true;
                    }
                }
            }
        }
        
        // notify watchers if any cards changed
        if (hasChanges) {
            this.fireWatchers();
        }
        
        this.checkRep();
        return this.look(playerId);
    }

    /**
     * @returns a string representation of this board for debugging
     */
    public toString(): string {
        let result = `Board ${this.rows}x${this.cols}\n`;
        
        for (let r = 0; r < this.rows; r++) {
            for (let c = 0; c < this.cols; c++) {
                const card = this.grid[r]?.[c];
                const state = this.states[r]?.[c];
                
                if (state === undefined) {
                    result += '[ERR ]';
                } else if (state.status === 'none') {
                    result += '[    ]';
                } else if (state.status === 'down') {
                    result += '[ ?? ]';
                } else {
                    const ctrl = state.controller ? `(${state.controller.substring(0, 2)})` : '   ';
                    result += `[${card}${ctrl}]`;
                }
                result += ' ';
            }
            result += '\n';
        }
        
        return result;
    }
}
