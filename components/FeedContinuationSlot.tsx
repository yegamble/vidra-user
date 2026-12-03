"use client";

import { setFeedContinuationNode } from "@/lib/feed-continuation";

/**
 * FeedContinuationSlot — where an auto-loading feed continues. A page places it
 * after the content that follows its feed (the home page's rails), so that
 * content keeps its place instead of sitting under a list with no end. Empty,
 * and so invisible, whenever the feed is not using it.
 */
export function FeedContinuationSlot() {
  return <div ref={setFeedContinuationNode} data-feed-continuation="" />;
}
