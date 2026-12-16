package com.ximanuki.swipedeck

/**
 * Whether `MainActivity` is currently resumed. Read by the background summary check to skip OS
 * notifications while the deck is on screen (#411). Process-local on purpose: a process started
 * by WorkManager or the boot receiver has no visible activity and starts as `false`.
 */
object AppVisibility {
    @Volatile
    var foreground: Boolean = false
}
