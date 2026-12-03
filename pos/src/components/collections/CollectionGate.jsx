import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { CollectionsService } from "@/services/collections.service";
import LoadingSpinner from "@/components/shared/LoadingSpinner";
import CheckpointScreen from "./CheckpointScreen";

const dismissKey = (userId, day) => `fw_checkpoint_later_${userId}_${day}`;
const readDismissed = (key) => {
  try {
    return sessionStorage.getItem(key) === "1";
  } catch {
    return false;
  }
};

/**
 * Daily collection checkpoint in front of the POS. Checked when the user
 * signs in (this component mounts per user). Owners and days without a
 * checkpoint go straight through.
 *
 * enforce: the POS opens only once the day's checkpoint is approved.
 * record:  the checkpoint is shown, but "Later" lets the user through for
 *          this session (rollout period).
 * If the checkpoint can't be loaded, the POS opens: a fault here must not
 * stop sales.
 */
const CollectionGate = ({ children }) => {
  const { user } = useAuth();
  const [status, setStatus] = useState(null);
  const [failed, setFailed] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  const load = useCallback(async (next) => {
    if (next) {
      setStatus(next);
      return;
    }
    try {
      setStatus(await CollectionsService.status());
      setFailed(false);
    } catch (err) {
      console.error("[Checkpoint] Could not load:", err);
      setFailed(true);
    }
  }, []);

  // First load when the user signs in (state is set only when the request returns).
  useEffect(() => {
    let alive = true;
    CollectionsService.status()
      .then((s) => alive && setStatus(s))
      .catch((err) => {
        console.error("[Checkpoint] Could not load:", err);
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const key = status && user ? dismissKey(user.id, status.businessDate) : null;
  const later = dismissed || (key ? readDismissed(key) : false);

  if (failed) return children;
  if (!status) return <LoadingSpinner />;
  if (!status.required) return children;
  if (!status.blocking && later) return children;

  return (
    <CheckpointScreen
      status={status}
      onRefresh={load}
      onContinue={
        status.blocking
          ? null
          : () => {
              try {
                sessionStorage.setItem(key, "1");
              } catch {
                /* private mode: just this render */
              }
              setDismissed(true);
            }
      }
    />
  );
};

export default CollectionGate;
