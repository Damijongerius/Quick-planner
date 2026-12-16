"use client";

import { useEffect, useRef, useState } from "react";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { Power, Check, AlertCircle } from "lucide-react";
import { wakePc } from "@/app/profile/actions";

export function WakePcModal({ isOpen, onClose }: Readonly<{ isOpen: boolean; onClose: () => void }>) {
  const [status, setStatus] = useState<"idle" | "loading" | "success" | "error">("idle");
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  const handleWake = async () => {
    setStatus("loading");
    try {
      const res = await wakePc();
      if (res.success) {
        setStatus("success");
        if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
        closeTimerRef.current = setTimeout(() => {
          setStatus("idle");
          onClose();
        }, 2000);
      } else {
        setStatus("error");
      }
    } catch {
      setStatus("error");
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Wake Local Machine"
      subtitle="Send a Wake-on-LAN magic packet to your configured workstation"
    >
      <div className="flex flex-col items-center gap-6 py-xl">
        <div className="flex h-24 w-24 items-center justify-center rounded-full border border-border bg-active shadow-sm">
          <Power size={48} className={status === "success" ? "text-success" : "text-accent"} />
        </div>

        <div className="text-center">
          <h3 className="text-lg font-bold">Configured Workstation</h3>
          <p className="text-sm text-meta">Target configured via server environment</p>
        </div>

        {status === "error" && (
          <div className="flex items-center gap-2 rounded-lg bg-danger-soft px-md py-sm text-sm text-danger">
            <AlertCircle size={16} /> Failed to send packet
          </div>
        )}

        <Button
          onClick={handleWake}
          loading={status === "loading"}
          variant={status === "success" ? "secondary" : "primary"}
          className="mt-4 w-full"
          icon={status === "success" ? <Check size={18} /> : <Power size={18} />}
        >
          {status === "success" ? "Magic Packet Sent!" : "Power On Machine"}
        </Button>
      </div>
    </Modal>
  );
}
