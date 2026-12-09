on pressButton(buttonName)
    tell application "System Events"
        repeat 30 times
            set windowsAvailable to windows of (first application process whose bundle identifier is "com.cuberoot.transportdesk.server")
            if (count of windowsAvailable) > 0 then
                set uiElements to entire contents of item 1 of windowsAvailable
                repeat with uiElement in uiElements
                    try
                        if role of uiElement is "AXButton" and name of uiElement is buttonName and enabled of uiElement then
                            perform action "AXPress" of uiElement
                            return
                        end if
                    end try
                end repeat
            end if
            delay 1
        end repeat
    end tell
    error "Enabled native button not found: " & buttonName
end pressButton

on run argv
    my pressButton(item 1 of argv)
end run
