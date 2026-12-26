import AppKit
import Foundation

private final class MenuBarHiderController {
    static let shared = MenuBarHiderController()
    private let lock = NSLock()
    private var separatorItem: NSStatusItem?
    private var hidden: Bool = false
    private let autosaveKey = "com.glint.menubar.hider.separator"

    private func runOnMain<T>(_ block: () -> T) -> T {
        if Thread.isMainThread {
            return block()
        }
        return DispatchQueue.main.sync(execute: block)
    }

    private func removeSeparatorItemOnMain(_ item: NSStatusItem) {
        if let button = item.button {
            button.title = ""
            button.image = nil
            button.toolTip = nil
        }
        item.length = 0
        item.isVisible = false
        NSStatusBar.system.removeStatusItem(item)
    }

    func initialize() {
        lock.lock()
        let isHiddenNow = hidden
        let existing = isHiddenNow ? nil : separatorItem
        if !isHiddenNow {
            separatorItem = nil
        }
        lock.unlock()

        // Never create a placeholder dot or extra NSStatusItem while menu bar hiding is off.
        if let item = existing {
            runOnMain {
                self.removeSeparatorItemOnMain(item)
            }
        }
    }

    func setHidden(_ nextHidden: Bool) -> Bool {
        if nextHidden {
            lock.lock()
            let existing = separatorItem
            lock.unlock()

            let item: NSStatusItem = runOnMain {
                // Lazily create a clean, empty, dot-free spacer to the LEFT of Glint's tray icon.
                // Expanding length pushes left-hand third-party icons off-screen without displacing Glint itself.
                let statusItem = existing ?? NSStatusBar.system.statusItem(withLength: 10_000)
                statusItem.autosaveName = self.autosaveKey
                if let button = statusItem.button {
                    button.title = ""
                    button.image = nil
                    button.toolTip = nil
                    button.isEnabled = false
                }
                statusItem.length = 10_000
                statusItem.isVisible = true
                return statusItem
            }

            lock.lock()
            separatorItem = item
            hidden = true
            lock.unlock()
            return true
        } else {
            lock.lock()
            let existing = separatorItem
            separatorItem = nil
            hidden = false
            lock.unlock()

            if let item = existing {
                runOnMain {
                    // Completely remove the spacer status item so zero dots or gaps remain in the menu bar.
                    self.removeSeparatorItemOnMain(item)
                }
            }
            return false
        }
    }

    func isHidden() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return hidden
    }

    func hasVisibleSeparatorItem() -> Bool {
        lock.lock()
        let item = separatorItem
        lock.unlock()
        guard let item = item else { return false }
        return runOnMain { item.isVisible }
    }
}

@_cdecl("glint_menubar_hider_init")
public func glint_menubar_hider_init() {
    MenuBarHiderController.shared.initialize()
}

@_cdecl("glint_menubar_hider_toggle")
public func glint_menubar_hider_toggle(_ hidden: Bool) -> Bool {
    return MenuBarHiderController.shared.setHidden(hidden)
}

@_cdecl("glint_menubar_hider_state")
public func glint_menubar_hider_state() -> Bool {
    return MenuBarHiderController.shared.isHidden()
}

@_cdecl("glint_menubar_hider_has_visible_item")
public func glint_menubar_hider_has_visible_item() -> Bool {
    return MenuBarHiderController.shared.hasVisibleSeparatorItem()
}
