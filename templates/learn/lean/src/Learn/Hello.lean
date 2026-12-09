namespace Learn

def greeting : String := "hello, lean"

theorem greeting_ne_empty : greeting ≠ "" := by decide

end Learn
