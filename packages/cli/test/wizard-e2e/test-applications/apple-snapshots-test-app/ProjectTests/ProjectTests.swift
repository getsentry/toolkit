import SwiftUI
import XCTest
@testable import Project

final class ProjectTests: XCTestCase {
    func testContentViewShowsText() {
        XCTAssertTrue(ContentView().body is Text)
    }
}
