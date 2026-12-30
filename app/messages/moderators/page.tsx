import { StaffThread } from "@/components/messaging/StaffThread";

// What the moderators sent to the signed-in person. A fixed route beside
// /messages/[id] because it is not a conversation: nobody can answer it.
export default function StaffMessagesPage() {
  return <StaffThread />;
}
