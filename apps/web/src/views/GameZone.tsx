import { useEffect, useMemo, useState } from "react";

export interface GameZonePlayer {
  id: string;
  displayName: string;
  username: string;
  avatar?: string | null;
}

export interface GameInvitation {
  inviteId: string;
  gameType: "tic-tac-toe";
  fromUser: GameZonePlayer;
}

export interface TicTacToeGame {
  gameId: string;
  board: Array<"X" | "O" | null>;
  players: { X: GameZonePlayer; O: GameZonePlayer };
  currentTurnUserId: string | null;
  winnerUserId: string | null;
  isDraw: boolean;
}

export interface TicTacToeScore {
  winsByPlayerId: Record<string, number>;
  draws: number;
}

interface GameZoneProps {
  currentUserId: string | null;
  users: GameZonePlayer[];
  searchUsers: (query: string) => Promise<GameZonePlayer[]>;
  invitations: GameInvitation[];
  game: TicTacToeGame | null;
  score: TicTacToeScore | null;
  inviteStatuses: Record<string, string>;
  isOnline: (user: GameZonePlayer) => boolean;
  onInvite: (userId: string) => void;
  onPlayAgain: (userId: string) => void;
  onRespond: (inviteId: string, accepted: boolean) => void;
  onMove: (cellIndex: number) => void;
}

export function GameZone({
  currentUserId,
  users,
  searchUsers,
  invitations,
  game,
  score,
  inviteStatuses,
  isOnline,
  onInvite,
  onPlayAgain,
  onRespond,
  onMove,
}: GameZoneProps) {
  const [query, setQuery] = useState("");
  const [directoryUsers, setDirectoryUsers] = useState(users);
  const [searchError, setSearchError] = useState("");
  useEffect(() => {
    setDirectoryUsers(users);
  }, [users]);
  const filteredUsers = useMemo(() => {
    const search = query.trim().replace(/^@/, "").toLowerCase();
    return directoryUsers
      .filter((user) => user.id !== currentUserId)
      .filter((user) =>
        !search ||
        user.displayName.toLowerCase().includes(search) ||
        user.username.replace(/^@/, "").toLowerCase().includes(search)
      )
      .slice(0, 100);
  }, [currentUserId, directoryUsers, query]);

  useEffect(() => {
    if (!query.trim()) {
      setDirectoryUsers(users);
      setSearchError("");
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      void searchUsers(query.trim().replace(/^@/, "")).then((matches) => {
        if (!active) return;
        setDirectoryUsers(matches);
        setSearchError("");
      }).catch((error: unknown) => {
        if (!active) return;
        console.error("Could not search Game Zone users:", error);
        setSearchError("Could not search users. Please try again.");
      });
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [query, searchUsers, users]);

  const isFinished = Boolean(game?.winnerUserId || game?.isDraw);
  const currentPlayer = game && (
    game.players.X.id === game.currentTurnUserId ? game.players.X :
      game.players.O.id === game.currentTurnUserId ? game.players.O : null
  );
  const statusText = !game
    ? "Invite a player; the match starts when both are online."
    : game.winnerUserId
      ? game.winnerUserId === currentUserId ? "You won!" : `${game.players.X.id === game.winnerUserId ? game.players.X.displayName : game.players.O.displayName} won`
      : game.isDraw
        ? "It's a draw."
        : game.currentTurnUserId === currentUserId
          ? "Your turn"
          : `${currentPlayer?.displayName || "Opponent"}'s turn`;

  return (
    <div className="game-zone">
      <header className="game-zone-header">
        <div>
          <h1 className="pgt">Game Zone</h1>
          <p className="pgs">Quick games to play together</p>
        </div>
        <span className="game-zone-pill">🎮 Tic-Tac-Toe</span>
      </header>

      <div className="game-zone-grid">
        <section className="game-zone-board-card cardx" aria-label="Tic-Tac-Toe game">
          <div className="game-zone-board-heading">
            <div>
              <h2>Tic-Tac-Toe</h2>
              <p className={game?.currentTurnUserId === currentUserId ? "game-zone-turn-status your-turn" : "game-zone-turn-status"} role="status" aria-live="polite">
                {statusText}
              </p>
            </div>
            {game && (
              <div className="game-zone-score">
                <span className={game.currentTurnUserId === game.players.X.id ? "active" : ""}>
                  <b className="game-mark-x">X</b> {game.players.X.displayName}
                  <strong>{score?.winsByPlayerId[game.players.X.id] ?? 0}</strong>
                </span>
                <span className={game.currentTurnUserId === game.players.O.id ? "active" : ""}>
                  <b className="game-mark-o">O</b> {game.players.O.displayName}
                  <strong>{score?.winsByPlayerId[game.players.O.id] ?? 0}</strong>
                </span>
                <small className="game-zone-draw-score">Draws: {score?.draws ?? 0}</small>
              </div>
            )}
          </div>

          {game ? (
            <div className={`game-zone-board${isFinished ? " finished" : ""}${game.currentTurnUserId === currentUserId ? " your-turn" : ""}`}>
              {game.board.map((mark, index) => (
                <button
                  type="button"
                  className={`game-zone-cell${mark ? ` mark-${mark.toLowerCase()}` : ""}`}
                  key={index}
                  aria-label={mark ? `Square ${index + 1}: ${mark}` : `Play square ${index + 1}`}
                  disabled={
                    Boolean(mark) ||
                    isFinished ||
                    game.currentTurnUserId !== currentUserId
                  }
                  onClick={() => onMove(index)}
                >
                  {mark || ""}
                </button>
              ))}
            </div>
          ) : (
            <div className="game-zone-empty-board" aria-hidden="true">
              <span>X</span><span /><span>O</span>
              <span /><span>X</span><span />
              <span>O</span><span /><span />
            </div>
          )}
          {game && isFinished && (
            <div className="game-zone-finished-actions">
              <p className="game-zone-finished-hint">Series score</p>
              <button
                type="button"
                className="btn"
                disabled={Boolean(inviteStatuses[
                  game.players.X.id === currentUserId ? game.players.O.id : game.players.X.id
                ])}
                onClick={() => onPlayAgain(
                  game.players.X.id === currentUserId ? game.players.O.id : game.players.X.id
                )}
              >
                {inviteStatuses[
                  game.players.X.id === currentUserId ? game.players.O.id : game.players.X.id
                ] || "Play Again"}
              </button>
            </div>
          )}
        </section>

        <aside className="game-zone-sidebar">
          {invitations.length > 0 && (
            <section className="game-zone-panel cardx">
              <h2>Game invitations <span>{invitations.length}</span></h2>
              {invitations.map((invite) => (
                <div className="game-zone-invitation" key={invite.inviteId}>
                  <div className="game-zone-user-avatar">
                    {invite.fromUser.avatar
                      ? <img src={invite.fromUser.avatar} alt="" />
                      : invite.fromUser.displayName[0]?.toUpperCase() || "?"}
                  </div>
                  <div className="game-zone-user-copy">
                    <b>{invite.fromUser.displayName}</b>
                    <small>wants to play Tic-Tac-Toe</small>
                  </div>
                  <button type="button" className="btn ghost" onClick={() => onRespond(invite.inviteId, false)}>
                    Decline
                  </button>
                  <button type="button" className="btn" onClick={() => onRespond(invite.inviteId, true)}>
                    Play
                  </button>
                </div>
              ))}
            </section>
          )}

          <section className="game-zone-panel cardx">
            <h2>Invite a player</h2>
            <p className="game-zone-panel-description">Search anyone on ConnectSphere. Offline users receive the invitation when they come online.</p>
            <label className="search game-zone-search">
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search by name or username"
                aria-label="Search users to invite"
              />
            </label>
            {searchError && <p className="game-zone-no-users" role="alert">{searchError}</p>}
            <div className="game-zone-user-list">
              {filteredUsers.map((user) => {
                const online = isOnline(user);
                const status = inviteStatuses[user.id];
                return (
                  <div className="game-zone-user" key={user.id}>
                    <div className="game-zone-user-avatar">
                      {user.avatar
                        ? <img src={user.avatar} alt="" />
                        : user.displayName[0]?.toUpperCase() || "?"}
                    </div>
                    <div className="game-zone-user-copy">
                      <b>{user.displayName}</b>
                      <small>@{user.username.replace(/^@/, "")}</small>
                    </div>
                    <span className={`game-zone-presence${online ? " online" : ""}`}>
                      {online ? "Online" : "Offline"}
                    </span>
                    <button
                      type="button"
                      className="btn"
                      disabled={Boolean(status)}
                      onClick={() => onInvite(user.id)}
                    >
                      {status || "Invite"}
                    </button>
                  </div>
                );
              })}
              {filteredUsers.length === 0 && (
                <p className="game-zone-no-users">No users match that search.</p>
              )}
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
