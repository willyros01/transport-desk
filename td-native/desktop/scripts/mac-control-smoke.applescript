on pressButton(buttonName, componentName, guiPid)
    set appIdentifier to "com.cuberoot.transportdesk." & componentName
    tell application "System Events"
        set targetProcess to missing value
        repeat with candidate in application processes
            if (unix id of candidate) is guiPid then
                set targetProcess to candidate
                exit repeat
            end if
        end repeat
        if targetProcess is missing value then error "No graphical process for " & componentName & " with PID " & guiPid
        set actualId to bundle identifier of targetProcess
        log "Target: " & (name of targetProcess) & ", PID " & guiPid & ", bundle " & actualId & ", expected " & appIdentifier
        if actualId is not appIdentifier then error "Wrong application for " & componentName
        set frontmost of targetProcess to true
        set attemptCount to 0
        repeat 30 times
            set attemptCount to attemptCount + 1
            set windowsAvailable to windows of targetProcess
            set uiElements to {}
            -- The window updates its status in place; if its element list changes while being read, read it again.
            try
                if (count of windowsAvailable) > 0 then set uiElements to entire contents of window 1 of targetProcess
            on error readError
                log "Window not readable yet: " & readError
            end try
            log "Windows: " & (count of windowsAvailable) & ", elements: " & (count of uiElements)
            if (count of uiElements) > 0 then
                repeat with uiElement in uiElements
                    try
                        set elementName to name of uiElement
                        if elementName is missing value or elementName is "" then set elementName to description of uiElement
                        if role of uiElement is "AXButton" and attemptCount is 3 then log "Button seen: " & elementName
                        if role of uiElement is "AXButton" and elementName is not missing value and elementName starts with buttonName then
                            log "Found " & elementName & ", accessibility enabled: " & (enabled of uiElement)
                            if not (enabled of uiElement) then error "Wait for an enabled control"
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
    my pressButton(item 1 of argv, item 2 of argv, (item 3 of argv) as integer)
end run

on clickClientAt(x, y)
    set mouseScript to system attribute "TD_NATIVE_MOUSE_SCRIPT"
    do shell script "/usr/bin/swift " & quoted form of mouseScript & " " & x & " " & y
end clickClientAt
