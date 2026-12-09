on pressButton(buttonName, componentName)
    set appIdentifier to "com.cuberoot.transportdesk." & componentName
    tell application "System Events"
        set targetProcess to first application process whose bundle identifier is appIdentifier
        set frontmost of targetProcess to true
        if componentName is "client" then
            delay 1
            key code 125 using {command down}
        end if
        repeat 30 times
            set windowsAvailable to windows of (first application process whose bundle identifier is appIdentifier)
            if (count of windowsAvailable) > 0 then
                set uiElements to entire contents of item 1 of windowsAvailable
                repeat with uiElement in uiElements
                    try
                        if role of uiElement is "AXButton" and name of uiElement is buttonName and enabled of uiElement then
                            try
                                set value of attribute "AXFocused" of uiElement to true
                            end try
                            try
                                perform action "AXScrollToVisible" of uiElement
                            end try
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
    set componentName to "server"
    if (count of argv) > 1 then set componentName to item 2 of argv
    my pressButton(item 1 of argv, componentName)
end run
