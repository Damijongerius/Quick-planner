"use server";

import { auth } from "@/auth";
import wol from "wake_on_lan";

export async function wakePc() {
  const session = await auth();
  const allowedEmail = process.env.WOL_ALLOWED_EMAIL;
  const macAddress = process.env.WOL_MAC_ADDRESS;

  if (!allowedEmail || !macAddress || session?.user?.email !== allowedEmail) {
    throw new Error("Unauthorized");
  }

  const broadcastAddresses = (process.env.WOL_BROADCAST_ADDRESSES || "255.255.255.255").split(",");

  return new Promise<{ success: boolean }>((resolve) => {
    let completed = 0;
    let hasError = false;

    broadcastAddresses.forEach((address) => {
      wol.wake(macAddress, { address: address.trim() }, (error: Error | null) => {
        completed++;
        if (error) hasError = true;

        if (completed === broadcastAddresses.length) {
          if (hasError) console.error("Some Wake-on-LAN packets failed.");
          resolve({ success: !hasError });
        }
      });
    });
  });
}
