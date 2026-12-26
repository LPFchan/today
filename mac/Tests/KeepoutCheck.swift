import Foundation

@main struct KeepoutCheck {
    static func main() throws {
        let base: [String: Any] = ["day": "2026-10-06", "keepout": [
            "key": "wake", "name": "wake up", "kind": "fixed", "since": 1000,
            "needs": ["wake", "photo"], "canStart": false, "canDone": true, "doneAfter": 1000
        ]]
        let old = try JSONDecoder().decode(KeepoutReply.self, from: JSONSerialization.data(withJSONObject: base))
        precondition(old.keepout?.have == [])
        precondition(old.keepout?.remainingNeeds == ["wake", "photo"])
        var present = base
        var lock = present["keepout"] as! [String: Any]
        lock["have"] = ["wake"]
        present["keepout"] = lock
        let accepted = try JSONDecoder().decode(KeepoutReply.self, from: JSONSerialization.data(withJSONObject: present))
        precondition(accepted.keepout?.have == ["wake"])
        precondition(accepted.keepout?.remainingNeeds == ["photo"])
        let cached = try JSONDecoder().decode(KeepoutReply.self, from: JSONEncoder().encode(accepted))
        precondition(cached == accepted)
        precondition(accepted.keepout?.snoozedUntil == nil)
        lock["snoozedUntil"] = 61000
        present["keepout"] = lock
        let snoozed = try JSONDecoder().decode(KeepoutReply.self, from: JSONSerialization.data(withJSONObject: present))
        precondition(snoozed.keepout?.snoozedUntil == Date(timeIntervalSince1970: 61))
        let snoozedCache = try JSONDecoder().decode(KeepoutReply.self, from: JSONEncoder().encode(snoozed))
        precondition(snoozedCache == snoozed)
        lock["snoozedUntil"] = nil
        lock["needs"] = ["wake", "done"]
        lock["have"] = ["wake", "done"]
        present["keepout"] = lock
        let button = try JSONDecoder().decode(KeepoutReply.self, from: JSONSerialization.data(withJSONObject: present))
        precondition(button.keepout?.remainingNeeds == ["done"])
        lock["have"] = "wake"
        present["keepout"] = lock
        do {
            _ = try JSONDecoder().decode(KeepoutReply.self, from: JSONSerialization.data(withJSONObject: present))
            fatalError("invalid proof shape decoded")
        } catch DecodingError.typeMismatch { }
        let t = Date(timeIntervalSince1970: 100_000)
        precondition(KeepoutPoll.interval(now: t, active: false, urgent: true, locks: []) == 3)
        precondition(KeepoutPoll.interval(now: t, active: true, urgent: false, locks: []) == 15)
        precondition(KeepoutPoll.interval(now: t, active: false, urgent: false, locks: nil) == 15)
        precondition(KeepoutPoll.interval(now: t, active: false, urgent: false, locks: []) == 60)
        precondition(KeepoutPoll.interval(now: t, active: false, urgent: false, locks: [t + 121]) == 60)
        precondition(KeepoutPoll.interval(now: t, active: false, urgent: false, locks: [t + 120]) == 15)
        precondition(KeepoutPoll.interval(now: t, active: false, urgent: false, locks: [t - 300]) == 15)
        precondition(KeepoutPoll.interval(now: t, active: false, urgent: false, locks: [t - 301]) == 60)

        // Memberwise Keepout initializer round-trips identically through Codable.
        let direct = Keepout(
            key: "wake",
            name: "wake up",
            kind: "fixed",
            since: Date(timeIntervalSince1970: 1),
            until: Date(timeIntervalSince1970: 61),
            needs: ["wake"],
            have: [],
            canStart: false,
            canDone: true,
            doneAfter: Date(timeIntervalSince1970: 1),
            snoozedUntil: nil
        )
        let roundTripped = try JSONDecoder().decode(Keepout.self, from: JSONEncoder().encode(direct))
        precondition(roundTripped == direct)

        // L10n script/region resolution, format interpolation, and key parity across locales.
        for code in ["zh-Hans", "zh-Hans-CN", "zh-Hans-US", "zh-CN", "zh-SG", "zh"] {
            precondition(L10n.localeKey(for: code) == "zh-Hans", "expected zh-Hans for \(code)")
            precondition(L10n.tr("Keepout now", preferredLanguages: [code]) == "当前锁定")
        }
        for code in ["zh-Hant", "zh-Hant-TW", "zh-Hant-HK", "zh-TW", "zh-HK", "zh-MO"] {
            precondition(L10n.localeKey(for: code) == "zh-Hant", "expected zh-Hant for \(code)")
            precondition(L10n.tr("Keepout now", preferredLanguages: [code]) == "目前鎖定")
        }
        precondition(L10n.tr("Keepout now", preferredLanguages: ["en-US", "ko-KR"]) == "Keepout now")
        precondition(String(format: L10n.tr("in %@", preferredLanguages: ["zh-Hans-CN"]), "12 min") == "12 min 后")
        precondition(String(format: L10n.tr("in %@", preferredLanguages: ["zh-Hant-TW"]), "12 min") == "12 min 後")
        precondition(String(format: L10n.tr("in %@", preferredLanguages: ["ko-KR"]), "12 min") == "12 min 뒤에")
        precondition(String(format: L10n.tr("in %@", preferredLanguages: ["en-US"]), "12 min") == "in 12 min")
        let koKeys = Set(L10n.locales["ko"]!.keys)
        for (locale, table) in L10n.locales {
            precondition(Set(table.keys) == koKeys, "locale \(locale) key mismatch")
            let formatted = String(format: table["in %@"]!, "12 min")
            precondition(!formatted.contains("%@"), "raw %@ leaked for \(locale): \(formatted)")
        }

        print("Keepout compatibility, cache round-trip, and L10n checks passed")
    }
}
